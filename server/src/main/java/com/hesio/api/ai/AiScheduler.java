package com.hesio.api.ai;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Instant;

/**
 * Fixed-delay poller for automatic AI extraction. Every tick it asks
 * {@link AiExtractionService#runDueAuto(Instant)} to look at projects with auto-extraction
 * enabled and analyse discussions that have new messages and whose interval has elapsed.
 */
@Component
public class AiScheduler {
    private static final Logger log = LoggerFactory.getLogger(AiScheduler.class);

    private final AiExtractionService extraction;

    @Value("${hesio.ai.scheduler.enabled:true}")
    private boolean enabled;

    public AiScheduler(AiExtractionService extraction) {
        this.extraction = extraction;
    }

    @Scheduled(fixedDelayString = "${hesio.ai.scheduler.tick-ms:60000}",
            initialDelayString = "${hesio.ai.scheduler.initial-delay-ms:20000}")
    public void tick() {
        if (!enabled) return;
        try {
            extraction.runDueAuto(Instant.now());
        } catch (Exception e) {
            log.warn("AI scheduler tick failed: {}", e.getMessage());
        }
    }
}
