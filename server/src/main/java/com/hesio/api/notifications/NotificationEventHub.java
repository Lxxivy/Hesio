package com.hesio.api.notifications;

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
 * 通知中心实时推送通道（Server-Sent Events）。
 *
 * <p>设计要点：</p>
 * <ul>
 *   <li><b>按用户隔离</b>：频道键是服务端解析的当前登录用户 id；用户只能连接/接收自己的频道，
 *       不接受客户端传入的 userId。未读数始终按该用户的 {@code COUNT(*)} 重新查询。</li>
 *   <li><b>事务提交后投递</b>：领域事件由 {@link NotificationEventListener} 在 AFTER_COMMIT 阶段交给
 *       {@link #broadcast(NotificationChangeEvent)}，后者只负责入队；真正的计数/发送在专用分发线程中完成。
 *       因此计数查询不在调用方的事务连接上执行（不会读到 REPEATABLE READ 的旧快照），也不会让慢客户端阻塞写接口。</li>
 *   <li><b>顺序与权威未读数</b>：每个用户的读取未读数与逐个发送都在该频道的锁内完成，同一用户的事件串行化；
 *       {@code ready} 首帧也在同一把锁内写入，之后才允许分发线程向该连接发送通知事件。</li>
 *   <li><b>故障隔离</b>：每个连接独立 try/catch，发送/心跳失败只从频道移除该连接并结束它，其余连接不受影响。</li>
 *   <li><b>单实例边界</b>：连接表仅在本 JVM 内存中，不保存历史事件。多实例部署时需把
 *       {@link NotificationChangeEvent} 经共享消息通道（如 Redis pub/sub）扇出到各实例；当前实现不跨实例转发，
 *       客户端重连后通过 {@code GET /api/notifications} 与 {@code ready.unread} 恢复权威状态。</li>
 * </ul>
 */
@Component
public class NotificationEventHub {
    private static final Logger log = LoggerFactory.getLogger(NotificationEventHub.class);

    /** SSE 命名事件：连接建立后的首帧，data 含 type/unread/heartbeatMs/connectionId。 */
    public static final String EVENT_READY = "ready";
    /** SSE 命名事件：通知新建、已读、未读、全部已读的实时变更。 */
    public static final String EVENT_NOTIFICATION = "notification";

    /** 分发队列上限；实时推送是尽力而为的旁路，溢出时丢弃并依赖客户端重连/重新拉取恢复。 */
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

    public NotificationEventHub(JdbcTemplate jdbc,
                                @Value("${hesio.notifications.sse.enabled:true}") boolean enabled,
                                @Value("${hesio.notifications.sse.heartbeat-ms:5000}") long heartbeatMs,
                                @Value("${hesio.notifications.sse.timeout-ms:0}") long timeoutMs,
                                @Value("${hesio.notifications.sse.max-connections-per-user:32}") int maxConnectionsPerUser) {
        this.jdbc = jdbc;
        this.enabled = enabled;
        this.heartbeatMs = Math.max(100L, heartbeatMs);
        this.timeoutMs = Math.max(0L, timeoutMs);
        this.maxConnectionsPerUser = Math.max(1, maxConnectionsPerUser);
    }

    /** 启动守护心跳线程与事件分发线程；二者均为 daemon，不阻止 JVM 退出，并在 {@link #shutdown()} 中关闭。 */
    @PostConstruct
    public void start() {
        if (!enabled) {
            log.info("notification SSE disabled (hesio.notifications.sse.enabled=false)");
            return;
        }
        heartbeatScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "hesio-sse-heartbeat");
            t.setDaemon(true);
            return t;
        });
        heartbeatTask = heartbeatScheduler.scheduleAtFixedRate(
                this::heartbeatTick, heartbeatMs, heartbeatMs, TimeUnit.MILLISECONDS);
        dispatcher = new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(DISPATCH_QUEUE_CAPACITY),
                r -> {
                    Thread t = new Thread(r, "hesio-sse-dispatch");
                    t.setDaemon(true);
                    return t;
                },
                (task, executor) -> log.warn("notification SSE dispatch queue is full; dropping an event"));
        log.info("notification SSE enabled: heartbeatMs={}, timeoutMs={}, maxConnectionsPerUser={}",
                heartbeatMs, timeoutMs, maxConnectionsPerUser);
    }

    /** 停机时先拒绝新连接与心跳，再结束全部 SSE 连接并释放频道；不改动任何数据库状态。 */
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
     * 为当前登录用户建立一条 SSE 连接并立即发送 ready 首帧。
     * 名额检查、初始权威未读数查询与 ready 写入都在用户频道锁内完成；
     * 频道锁内只做映射的短原子操作（不加 CHM 映射回调锁），避免与清理路径产生锁顺序反转。
     * 超限时在返回 emitter / 提交 SSE 响应前抛出 429，由全局异常处理器写 JSON 错误体。
     */
    public SseEmitter open(String userId) {
        if (!enabled) throw new ApiException(503, "event_stream_disabled", "实时通知未启用");
        while (true) {
            if (closed.get()) throw new ApiException(503, "event_stream_unavailable", "实时通知暂不可用，请稍后重试");
            UserChannel channel = channels.get(userId);
            if (channel == null) {
                UserChannel created = new UserChannel();
                UserChannel existing = channels.putIfAbsent(userId, created);
                channel = existing != null ? existing : created;
            }
            SseEmitter emitter;
            Subscriber sub;
            synchronized (channel) {
                // 并发的最后一次清理/停机可能已把空频道移出映射；不复用被摘除的频道，重新获取或登记。
                if (channels.get(userId) != channel) continue;
                if (channel.subscribers.size() >= maxConnectionsPerUser) {
                    throw new ApiException(429, "too_many_event_streams",
                            "实时通知连接数已达上限（每用户最多 " + maxConnectionsPerUser + " 个并发连接），请关闭多余页面后重试");
                }
                int unread;
                try {
                    unread = countUnread(userId);
                } catch (Exception e) {
                    log.warn("notification SSE open failed to count unread for user {}: {}", userId, e.toString());
                    if (channel.subscribers.isEmpty()) channels.remove(userId, channel);
                    throw new ApiException(503, "event_stream_unavailable", "实时通知暂不可用，请稍后重试");
                }
                emitter = new SseEmitter(timeoutMs);
                sub = new Subscriber(emitter, newConnectionId());
                // 先登记清理回调：正常完成、超时、错误都会释放该连接占用的名额（removeSubscriber 幂等）。
                emitter.onCompletion(() -> removeSubscriber(userId, sub));
                emitter.onTimeout(() -> {
                    removeSubscriber(userId, sub);
                    completeQuietly(emitter);
                });
                emitter.onError(t -> removeSubscriber(userId, sub));
                Map<String, Object> ready = new LinkedHashMap<>();
                ready.put("type", EVENT_READY);
                ready.put("unread", unread);
                ready.put("heartbeatMs", heartbeatMs);
                ready.put("connectionId", sub.connectionId);
                try {
                    // 尚未返回给 Spring 的 SseEmitter 会把首帧缓冲为 early send，返回后按序写出。
                    emitter.send(SseEmitter.event().name(EVENT_READY).data(ready, MediaType.APPLICATION_JSON));
                } catch (Exception e) {
                    log.debug("notification SSE ready send failed for user {}: {}", userId, e.toString());
                    if (channel.subscribers.isEmpty()) channels.remove(userId, channel);
                    throw new ApiException(503, "event_stream_unavailable", "实时通知暂不可用，请稍后重试");
                }
                channel.subscribers.add(sub);
            }
            // 关闭与登记并发：shutdown 可能未扫描到刚登记进频道的连接，在频道锁外补偿清理，避免停机时泄漏。
            if (closed.get()) {
                removeSubscriber(userId, sub);
                completeQuietly(emitter);
                throw new ApiException(503, "event_stream_unavailable", "实时通知暂不可用，请稍后重试");
            }
            return emitter;
        }
    }

    /**
     * 接收已提交事务的领域事件并排入单线程分发器（FIFO）。
     * 入队本身不做数据库/网络 IO 且不抛异常，绝不会影响调用方接口结果。
     */
    public void broadcast(NotificationChangeEvent event) {
        if (!enabled || event == null || event.userId() == null || event.userId().isEmpty() || closed.get()) return;
        ThreadPoolExecutor pool = dispatcher;
        if (pool == null || pool.isShutdown()) return;
        try {
            pool.execute(() -> {
                try {
                    deliver(event);
                } catch (RuntimeException e) {
                    log.warn("notification SSE delivery failed for action {}: {}", event.action(), e.toString());
                }
            });
        } catch (RuntimeException e) {
            log.debug("notification SSE event dropped (hub rejecting tasks): {}", event.action(), e);
        }
    }

    /**
     * 分发线程：在用户频道锁内重新查询权威未读数，再逐个连接发送 notification 事件。
     * 同一用户的“计数 + 发送”严格串行，未读数不会因并发登记/提交而回退；
     * 单个连接的发送异常只移除该连接并继续发送给同一用户的其他连接。
     */
    private void deliver(NotificationChangeEvent event) {
        if (closed.get()) return;
        String userId = event.userId();
        UserChannel channel = channels.get(userId);
        if (channel == null) return;
        List<Subscriber> failed = null;
        synchronized (channel) {
            if (channel.subscribers.isEmpty() || channels.get(userId) != channel) return;
            int unread;
            try {
                unread = countUnread(userId);
            } catch (Exception e) {
                log.warn("notification SSE skipped action {} for user {}: failed to count unread: {}",
                        event.action(), userId, e.toString());
                return;
            }
            Map<String, Object> payload = notificationPayload(event, unread);
            for (Subscriber sub : new ArrayList<>(channel.subscribers)) {
                if (sub.removed.get()) {
                    channel.subscribers.remove(sub);
                    continue;
                }
                try {
                    sub.emitter.send(SseEmitter.event().name(EVENT_NOTIFICATION).data(payload, MediaType.APPLICATION_JSON));
                } catch (Exception e) {
                    sub.removed.set(true);
                    channel.subscribers.remove(sub);
                    if (failed == null) failed = new ArrayList<>();
                    failed.add(sub);
                    log.debug("notification SSE removed failed connection {} of user {}: {}",
                            sub.connectionId, userId, e.toString());
                }
            }
            if (channel.subscribers.isEmpty()) channels.remove(userId, channel);
        }
        // complete/completeWithError 可能触发回调，放在频道锁外执行，避免与登记/清理产生锁顺序问题。
        if (failed != null) {
            for (Subscriber sub : failed) completeQuietly(sub.emitter);
        }
    }

    private void heartbeatTick() {
        if (closed.get() || channels.isEmpty()) return;
        try {
            sendHeartbeats();
        } catch (Throwable t) {
            // scheduleAtFixedRate 在任务抛异常后会停止后续执行，因此这里兜底吞掉并记录。
            log.warn("notification SSE heartbeat tick failed", t);
        }
    }

    /** 向每个存活连接发送 SSE 注释帧（": ping <毫秒时间戳>"），EventSource 会忽略注释，仅用于保活/探活。 */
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
                            log.debug("notification SSE heartbeat removed connection {} of user {}: {}",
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

    /** 发送前重新查询权威未读数；分发线程不处于事务中，每次查询都读取当前已提交的最新状态。 */
    private int countUnread(String userId) {
        Integer n = jdbc.queryForObject(
                "SELECT COUNT(*) FROM notifications WHERE user_id = ? AND `read` = 0",
                Integer.class, userId);
        return n == null ? 0 : Math.max(0, n);
    }

    private static Map<String, Object> notificationPayload(NotificationChangeEvent event, int unread) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("type", EVENT_NOTIFICATION);
        payload.put("action", event.action());
        payload.put("unread", Math.max(0, unread));
        if (event.notification() != null) payload.put("notification", event.notification());
        if (event.updated() != null) payload.put("updated", event.updated());
        return payload;
    }

    /** 非敏感短连接 id，仅用于日志/排障与 ready 帧标识，不携带用户 id、会话或 token。 */
    private String newConnectionId() {
        byte[] bytes = new byte[6];
        random.nextBytes(bytes);
        return "sse_" + HexFormat.of().formatHex(bytes);
    }

    private static void completeQuietly(SseEmitter emitter) {
        try {
            emitter.complete();
        } catch (Exception ignored) {
            // 连接可能已被容器结束；清理必须幂等且不能影响其他连接。
        }
    }

    /** 每个用户一个频道；subscribers 只在该频道锁内读写。 */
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
