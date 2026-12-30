package com.hesio.api.discussions;

import com.hesio.common.ApiException;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 讨论消息实时推送通道（Server-Sent Events）。
 *
 * <p>与通知流一致，每个连接只绑定服务端解析出的登录用户；真正的接收人列表在分发线程中
 * 按项目成员关系即时查询，因此用户不会收到其他项目的内容，被移出项目后也不会继续收到消息。
 * 单实例内存广播，不保存历史；客户端重连后通过已有的讨论详情与列表接口恢复权威状态。</p>
 */
@Component
public class DiscussionEventHub {
    private static final Logger log = LoggerFactory.getLogger(DiscussionEventHub.class);

    /** 连接建立后的首帧。 */
    public static final String EVENT_READY = "ready";
    /** 讨论新建或新增消息。 */
    public static final String EVENT_DISCUSSION = "discussion";

    private static final int DISPATCH_QUEUE_CAPACITY = 4096;

    private final JdbcTemplate jdbc;
    private final boolean enabled;
    private final long heartbeatMs;
    private final long timeoutMs;
    private final int maxConnectionsPerUser;
    private final ConcurrentHashMap<String, UserChannel> channels = new ConcurrentHashMap<>();
    private final SecureRandom random = new SecureRandom();
    private final AtomicBoolean closed = new AtomicBoolean(false);

    private ScheduledExecutorService heartbeatScheduler;
    private ScheduledFuture<?> heartbeatTask;
    private ThreadPoolExecutor dispatcher;

    public DiscussionEventHub(JdbcTemplate jdbc,
                              @Value("${hesio.discussions.sse.enabled:true}") boolean enabled,
                              @Value("${hesio.discussions.sse.heartbeat-ms:5000}") long heartbeatMs,
                              @Value("${hesio.discussions.sse.timeout-ms:0}") long timeoutMs,
                              @Value("${hesio.discussions.sse.max-connections-per-user:32}") int maxConnectionsPerUser) {
        this.jdbc = jdbc;
        this.enabled = enabled;
        this.heartbeatMs = Math.max(100L, heartbeatMs);
        this.timeoutMs = Math.max(0L, timeoutMs);
        this.maxConnectionsPerUser = Math.max(1, maxConnectionsPerUser);
    }

    @PostConstruct
    public void start() {
        if (!enabled) {
            log.info("discussion SSE disabled (hesio.discussions.sse.enabled=false)");
            return;
        }
        heartbeatScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "hesio-discussion-sse-heartbeat");
            t.setDaemon(true);
            return t;
        });
        heartbeatTask = heartbeatScheduler.scheduleAtFixedRate(
                this::heartbeatTick, heartbeatMs, heartbeatMs, TimeUnit.MILLISECONDS);
        dispatcher = new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(DISPATCH_QUEUE_CAPACITY),
                r -> {
                    Thread t = new Thread(r, "hesio-discussion-sse-dispatch");
                    t.setDaemon(true);
                    return t;
                },
                (task, executor) -> log.warn("discussion SSE dispatch queue is full; dropping an event"));
        log.info("discussion SSE enabled: heartbeatMs={}, timeoutMs={}, maxConnectionsPerUser={}",
                heartbeatMs, timeoutMs, maxConnectionsPerUser);
    }

    @PreDestroy
    public void shutdown() {
        closed.set(true);
        ScheduledFuture<?> task = heartbeatTask;
        if (task != null) task.cancel(false);
        ScheduledExecutorService scheduler = heartbeatScheduler;
        if (scheduler != null) scheduler.shutdownNow();
        ThreadPoolExecutor pool = dispatcher;
        if (pool != null) pool.shutdownNow();

        List<Subscriber> active = new ArrayList<>();
        for (UserChannel channel : channels.values()) {
            synchronized (channel) {
                active.addAll(channel.subscribers);
                channel.subscribers.clear();
            }
        }
        channels.clear();
        for (Subscriber sub : active) {
            sub.removed.set(true);
            completeQuietly(sub.emitter);
        }
    }

    /**
     * 为当前登录用户建立 SSE 连接：先发送 ready 首帧，再允许分发线程向该连接写事件。
     */
    public SseEmitter open(String userId) {
        if (!enabled) throw new ApiException(503, "event_stream_disabled", "实时消息未启用");
        while (true) {
            if (closed.get()) throw new ApiException(503, "event_stream_unavailable", "实时消息暂不可用，请稍后重试");
            UserChannel channel = channels.get(userId);
            if (channel == null) {
                UserChannel created = new UserChannel();
                UserChannel existing = channels.putIfAbsent(userId, created);
                channel = existing != null ? existing : created;
            }
            SseEmitter emitter;
            Subscriber sub;
            synchronized (channel) {
                if (channels.get(userId) != channel) continue;
                if (channel.subscribers.size() >= maxConnectionsPerUser) {
                    throw new ApiException(429, "too_many_discussion_streams",
                            "实时消息连接数已达上限（每用户最多 " + maxConnectionsPerUser + " 个并发连接），请关闭多余页面后重试");
                }
                emitter = new SseEmitter(timeoutMs);
                sub = new Subscriber(emitter, newConnectionId());
                emitter.onCompletion(() -> removeSubscriber(userId, sub));
                emitter.onTimeout(() -> {
                    removeSubscriber(userId, sub);
                    completeQuietly(emitter);
                });
                emitter.onError(t -> removeSubscriber(userId, sub));
                Map<String, Object> ready = new LinkedHashMap<>();
                ready.put("type", EVENT_READY);
                ready.put("heartbeatMs", heartbeatMs);
                ready.put("connectionId", sub.connectionId);
                try {
                    emitter.send(SseEmitter.event().name(EVENT_READY).data(ready, MediaType.APPLICATION_JSON));
                } catch (Exception e) {
                    log.debug("discussion SSE ready send failed for user {}: {}", userId, e.toString());
                    if (channel.subscribers.isEmpty()) channels.remove(userId, channel);
                    throw new ApiException(503, "event_stream_unavailable", "实时消息暂不可用，请稍后重试");
                }
                channel.subscribers.add(sub);
            }
            if (closed.get()) {
                removeSubscriber(userId, sub);
                completeQuietly(emitter);
                throw new ApiException(503, "event_stream_unavailable", "实时消息暂不可用，请稍后重试");
            }
            return emitter;
        }
    }

    /**
     * 已提交事务的讨论事件入队，由单线程分发器按提交顺序投递；绝不阻塞或影响写入接口。
     */
    public void broadcast(DiscussionChangeEvent event) {
        if (!enabled || event == null || event.projectId() == null || event.projectId().isEmpty()
                || event.discussionId() == null || event.discussionId().isEmpty() || closed.get()) return;
        ThreadPoolExecutor pool = dispatcher;
        if (pool == null || pool.isShutdown()) return;
        try {
            pool.execute(() -> {
                try {
                    deliver(event);
                } catch (RuntimeException e) {
                    log.warn("discussion SSE delivery failed for action {}: {}", event.action(), e.toString());
                }
            });
        } catch (RejectedExecutionException e) {
            log.debug("discussion SSE event dropped (hub is shutting down): {}", event.action());
        }
    }

    private void deliver(DiscussionChangeEvent event) {
        if (closed.get() || channels.isEmpty()) return;
        List<String> recipients;
        try {
            recipients = jdbc.queryForList(
                    "SELECT user_id FROM project_members WHERE project_id = ?",
                    String.class, event.projectId());
        } catch (Exception e) {
            log.warn("discussion SSE skipped action {} for project {}: failed to load members: {}",
                    event.action(), event.projectId(), e.toString());
            return;
        }
        if (recipients.isEmpty()) return;
        Map<String, Object> payload = discussionPayload(event);
        for (String userId : recipients) {
            if (closed.get()) return;
            UserChannel channel = channels.get(userId);
            if (channel == null) continue;
            List<Subscriber> failed = null;
            synchronized (channel) {
                if (channel.subscribers.isEmpty() || channels.get(userId) != channel) continue;
                for (Subscriber sub : new ArrayList<>(channel.subscribers)) {
                    if (sub.removed.get()) {
                        channel.subscribers.remove(sub);
                        continue;
                    }
                    try {
                        sub.emitter.send(SseEmitter.event()
                                .name(EVENT_DISCUSSION)
                                .data(payload, MediaType.APPLICATION_JSON));
                    } catch (Exception e) {
                        sub.removed.set(true);
                        channel.subscribers.remove(sub);
                        if (failed == null) failed = new ArrayList<>();
                        failed.add(sub);
                        log.debug("discussion SSE removed failed connection {} of user {}: {}",
                                sub.connectionId, userId, e.toString());
                    }
                }
                if (channel.subscribers.isEmpty()) channels.remove(userId, channel);
            }
            if (failed != null) {
                for (Subscriber sub : failed) completeQuietly(sub.emitter);
            }
        }
    }

    private static Map<String, Object> discussionPayload(DiscussionChangeEvent event) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("type", EVENT_DISCUSSION);
        payload.put("action", event.action());
        payload.put("projectId", event.projectId());
        payload.put("discussionId", event.discussionId());
        if (event.discussion() != null) payload.put("discussion", event.discussion());
        if (event.message() != null) payload.put("message", event.message());
        return payload;
    }

    private void heartbeatTick() {
        if (closed.get() || channels.isEmpty()) return;
        try {
            sendHeartbeats();
        } catch (Throwable t) {
            log.warn("discussion SSE heartbeat tick failed", t);
        }
    }

    private void sendHeartbeats() {
        long now = System.currentTimeMillis();
        for (Map.Entry<String, UserChannel> entry : channels.entrySet()) {
            if (closed.get()) return;
            String userId = entry.getKey();
            UserChannel channel = entry.getValue();
            List<Subscriber> failed = null;
            synchronized (channel) {
                if (!channel.subscribers.isEmpty()) {
                    for (Subscriber sub : new ArrayList<>(channel.subscribers)) {
                        if (sub.removed.get()) {
                            channel.subscribers.remove(sub);
                            continue;
                        }
                        try {
                            sub.emitter.send(SseEmitter.event().comment(" ping " + now));
                        } catch (Exception e) {
                            sub.removed.set(true);
                            channel.subscribers.remove(sub);
                            if (failed == null) failed = new ArrayList<>();
                            failed.add(sub);
                            log.debug("discussion SSE heartbeat removed connection {} of user {}: {}",
                                    sub.connectionId, userId, e.toString());
                        }
                    }
                }
                if (channel.subscribers.isEmpty()) channels.remove(userId, channel);
            }
            if (failed != null) {
                for (Subscriber sub : failed) completeQuietly(sub.emitter);
            }
        }
    }

    private void removeSubscriber(String userId, Subscriber sub) {
        if (sub == null || !sub.removed.compareAndSet(false, true)) return;
        UserChannel channel = channels.get(userId);
        if (channel == null) return;
        synchronized (channel) {
            channel.subscribers.remove(sub);
            if (channel.subscribers.isEmpty()) channels.remove(userId, channel);
        }
    }

    private String newConnectionId() {
        byte[] bytes = new byte[6];
        random.nextBytes(bytes);
        return "dsse_" + HexFormat.of().formatHex(bytes);
    }

    private static void completeQuietly(SseEmitter emitter) {
        try {
            emitter.complete();
        } catch (Exception ignored) {
            // 连接可能已被容器结束；清理必须幂等且不能影响其他连接。
        }
    }

    private static final class UserChannel {
        private final Set<Subscriber> subscribers = new LinkedHashSet<>();
    }

    private static final class Subscriber {
        private final SseEmitter emitter;
        private final String connectionId;
        private final AtomicBoolean removed = new AtomicBoolean(false);

        private Subscriber(SseEmitter emitter, String connectionId) {
            this.emitter = emitter;
            this.connectionId = connectionId;
        }
    }
}
