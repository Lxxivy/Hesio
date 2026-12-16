package com.hesio.api.ai;

import com.hesio.common.AuthContext;
import com.hesio.common.AuthUser;
import com.hesio.common.Json;
import com.hesio.common.ProjectAccess;
import com.hesio.common.ProjectAccessService;
import com.hesio.common.Web;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * AI discussion extraction endpoints (FR-AI):
 * project settings & connection test (owner), manual extraction (owner), proposal review
 * (owner approves -> item / rejects), runs history, official-AI wallet & demo checkout.
 */
@RestController
@RequestMapping("/api")
public class AiController {
    private final ProjectAccessService access;
    private final AiSettingsService settings;
    private final AiWalletService wallet;
    private final AiExtractionService extraction;

    public AiController(ProjectAccessService access, AiSettingsService settings, AiWalletService wallet,
                        AiExtractionService extraction) {
        this.access = access;
        this.settings = settings;
        this.wallet = wallet;
        this.extraction = extraction;
    }

    private ProjectAccess readProject(String projectRef) {
        AuthUser actor = AuthContext.require();
        return access.requireProjectAccess(projectRef, actor, ProjectAccessService.READ_ROLES.toArray(new String[0]));
    }

    private static String pid(ProjectAccess pa) {
        return Json.str(pa.project().get("id"));
    }

    @GetMapping("/projects/{projectId}/ai/settings")
    public Object getSettings(@PathVariable String projectId) {
        return settings.getSettingsDto(pid(readProject(projectId)));
    }

    @PutMapping("/projects/{projectId}/ai/settings")
    public Object saveSettings(@PathVariable String projectId,
                               @RequestBody(required = false) Map<String, Object> body,
                               HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        ProjectAccess pa = access.requireWritableProjectAccess(projectId, actor, "owner");
        return settings.saveSettings(pa.project(), actor, body == null ? Map.of() : body, Web.ip(request));
    }

    @PostMapping("/projects/{projectId}/ai/test")
    public Object testProvider(@PathVariable String projectId,
                               @RequestBody(required = false) Map<String, Object> body) {
        AuthUser actor = AuthContext.require();
        ProjectAccess pa = access.requireWritableProjectAccess(projectId, actor, "owner");
        return settings.testProvider(pa.project(), body == null ? Map.of() : body, actor);
    }

    @PostMapping("/projects/{projectId}/ai/extractions")
    public Object extract(@PathVariable String projectId,
                          @RequestBody(required = false) Map<String, Object> body,
                          HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        ProjectAccess pa = access.requireWritableProjectAccess(projectId, actor, "owner");
        Map<String, Object> b = body == null ? Map.of() : body;
        return extraction.extractManual(pa.project(), Json.str(b.get("discussionId")), actor, Web.ip(request));
    }

    @GetMapping("/projects/{projectId}/ai/proposals")
    public Object listProposals(@PathVariable String projectId,
                                @RequestParam(required = false) String status,
                                @RequestParam(required = false) String discussionId) {
        return extraction.listProposals(pid(readProject(projectId)), status, discussionId);
    }

    @GetMapping("/projects/{projectId}/ai/runs")
    public Object listRuns(@PathVariable String projectId, @RequestParam(required = false) Integer limit) {
        return extraction.listRuns(pid(readProject(projectId)), limit);
    }

    @PostMapping("/ai/proposals/{proposalId}/approve")
    public ResponseEntity<Object> approveProposal(@PathVariable String proposalId,
                                                  @RequestBody(required = false) Map<String, Object> body,
                                                  HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> result = extraction.approveProposal(proposalId, actor,
                body == null ? Map.of() : body, Web.ip(request));
        return ResponseEntity.status(201).body(result);
    }

    @PostMapping("/ai/proposals/{proposalId}/reject")
    public Object rejectProposal(@PathVariable String proposalId,
                                 @RequestBody(required = false) Map<String, Object> body,
                                 HttpServletRequest request) {
        AuthUser actor = AuthContext.require();
        return extraction.rejectProposal(proposalId, actor, body == null ? Map.of() : body, Web.ip(request));
    }

    @GetMapping("/ai/wallet")
    public Object getWallet() {
        AuthUser actor = AuthContext.require();
        return wallet.getWallet(actor.id);
    }

    @PostMapping("/ai/wallet/subscribe")
    public Object subscribe(@RequestBody(required = false) Map<String, Object> body) {
        AuthUser actor = AuthContext.require();
        Map<String, Object> b = body == null ? Map.of() : body;
        return wallet.subscribe(actor.id, Json.str(b.get("plan")));
    }
}
