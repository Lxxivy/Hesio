package com.hesio.api.discussions;

import java.util.Map;

/**
 * 讨论变更领域事件：新讨论创建、成员发言或讨论转化产生系统消息后，由业务事务发布。
 * 监听器只在事务提交成功后交给实时通道，回滚不会产生幽灵消息。
 *
 * @param projectId    所属项目；接收人由服务端按当前项目成员关系确定
 * @param discussionId 发生变化的讨论
 * @param action       created（新讨论）/ updated（新增消息）
 * @param discussion   新讨论详情 DTO（含消息）；updated 时为 null
 * @param message      新增消息 DTO；created 时为 null
 */
public record DiscussionChangeEvent(String projectId, String discussionId, String action,
                                    Map<String, Object> discussion, Map<String, Object> message) {
    public static final String CREATED = "created";
    public static final String UPDATED = "updated";

    public static DiscussionChangeEvent created(String projectId, String discussionId,
                                                Map<String, Object> discussion) {
        return new DiscussionChangeEvent(projectId, discussionId, CREATED, discussion, null);
    }

    public static DiscussionChangeEvent updated(String projectId, String discussionId,
                                                Map<String, Object> message) {
        return new DiscussionChangeEvent(projectId, discussionId, UPDATED, null, message);
    }
}
