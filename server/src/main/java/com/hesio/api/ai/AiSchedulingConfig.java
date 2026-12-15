package com.hesio.api.ai;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/** Enables the fixed-delay AI extraction poller ({@link AiScheduler}). */
@Configuration
@EnableScheduling
public class AiSchedulingConfig {
}
