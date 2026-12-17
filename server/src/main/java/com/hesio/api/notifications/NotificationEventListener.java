package com.hesio.api.notifications;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * 把通知变更领域事件桥接到实时通道。
 * <ul>
 *   <li>AFTER_COMMIT：所在事务（含调用方外层事务）提交成功后才投递，回滚不产生“幽灵通知”；</li>
 *   <li>fallbackExecution = true：没有事务同步的调用（如自动提交的单条写入）在发布点立即投递；</li>
 *   <li>推送是尽力而为的旁路：任何异常只记日志，绝不影响通知写入、已读/未读或全部已读接口的结果。</li>
 * </ul>
 */
@Component
public class NotificationEventListener {
    private static final Logger log = LoggerFactory.getLogger(NotificationEventListener.class);

    private final NotificationEventHub hub;

    public NotificationEventListener(NotificationEventHub hub) {
        this.hub = hub;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onNotificationChanged(NotificationChangeEvent event) {
        try {
            hub.broadcast(event);
        } catch (Exception e) {
            log.warn("notification SSE enqueue failed for action {}: {}",
                    event == null ? null : event.action(), e.toString());
        }
    }
}
