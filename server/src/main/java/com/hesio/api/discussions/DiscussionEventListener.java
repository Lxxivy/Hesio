package com.hesio.api.discussions;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * 把讨论变更领域事件桥接到实时通道：事务提交后（无事务时立即）投递；
 * 推送只是旁路，入队异常绝不影响讨论写入本身。
 */
@Component
public class DiscussionEventListener {
    private static final Logger log = LoggerFactory.getLogger(DiscussionEventListener.class);

    private final DiscussionEventHub hub;

    public DiscussionEventListener(DiscussionEventHub hub) {
        this.hub = hub;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onDiscussionChanged(DiscussionChangeEvent event) {
        try {
            hub.broadcast(event);
        } catch (Exception e) {
            log.warn("discussion SSE enqueue failed for action {}: {}",
                    event == null ? null : event.action(), e.toString());
        }
    }
}
