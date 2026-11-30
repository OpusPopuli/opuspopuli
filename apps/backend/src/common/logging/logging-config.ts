import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createLogger,
  createNestLogger,
  type LoggingConfig,
  LogLevel,
} from '@opuspopuli/logging-provider';

/**
 * How every backend process logs: one config, read from the environment, for
 * the injected StructuredLogger and for every `new Logger(...)` line alike.
 *
 * Deliberately light on imports. Entry points load this before preflight,
 * before Vault hydration and before any app module, so that the first line a
 * process writes is already redacted.
 */

/**
 * Resolve the log level from `LOG_LEVEL`, falling back to the NODE_ENV default.
 *
 * Exported for testing, and because the resolution rules are the whole point
 * of #1085's sibling issue #1094: until this existed, production was pinned to
 * INFO with no way to raise it. #1085 sat undiagnosed for months because the
 * one line explaining the failure was written at `debug`, in the only
 * environment that never emits it. Shipping code to move a log statement is
 * not a debugging strategy.
 *
 * An unrecognised value falls back to the default and says so at startup
 * rather than silently selecting nothing — a typo in `LOG_LEVEL` during an
 * incident should not quietly make the logs worse.
 */
export function resolveLogLevel(
  rawLevel: unknown,
  nodeEnv: unknown,
  warn: (message: string) => void = (m) => console.warn(m),
): LogLevel {
  const fallback = nodeEnv === 'production' ? LogLevel.INFO : LogLevel.DEBUG;

  if (rawLevel === undefined || rawLevel === null || rawLevel === '') {
    return fallback;
  }

  const candidate = String(rawLevel).trim().toLowerCase();
  const match = Object.values(LogLevel).find((level) => level === candidate);

  if (!match) {
    warn(
      `LOG_LEVEL="${String(rawLevel)}" is not a recognised level ` +
        `(${Object.values(LogLevel).join(', ')}). Falling back to "${fallback}".`,
    );
    return fallback;
  }

  return match;
}

interface LoggingEnv {
  LOG_LEVEL?: unknown;
  NODE_ENV?: unknown;
}

/**
 * `format` stays keyed to NODE_ENV on purpose: production keeps structured
 * JSON whatever the verbosity. Raising the level to debug an incident should
 * not also change the shape of every line the log pipeline is parsing.
 *
 * Redaction is on in every environment, not only production (the provider's
 * default): UAT and dev databases hold real accounts too (#1510).
 */
export function loggingConfig(
  serviceName: string,
  env: LoggingEnv,
): LoggingConfig {
  return {
    serviceName,
    level: resolveLogLevel(env.LOG_LEVEL, env.NODE_ENV),
    format: env.NODE_ENV === 'production' ? 'json' : 'pretty',
    redactPii: true,
  };
}

/** LoggingModule.forRootAsync options: the injected StructuredLogger. */
export function createLoggingConfig(serviceName: string) {
  return {
    imports: [],
    useFactory: (configService: ConfigService) =>
      loggingConfig(serviceName, {
        LOG_LEVEL: configService.get('LOG_LEVEL'),
        NODE_ENV: configService.get('NODE_ENV'),
      }),
    inject: [ConfigService],
  };
}

/**
 * Route every `new Logger(...)` line in this process through a
 * StructuredLogger (#1510): PII redaction, `LOG_LEVEL`, JSON in production.
 *
 * Without it, Nest writes those lines with its default ConsoleLogger, which
 * does none of that, and on 2026-11-29 every sign-in logged an email that way.
 * Call it first in every entry point — service and worker `main.ts`, operator
 * scripts — before preflight, so Vault hydration, a failed boot and Nest's
 * own startup lines all go through it. NestFactory leaves an installed logger
 * in place when it's given none. The log-hygiene spec fails for an entry
 * point that doesn't call it.
 */
export function installStructuredLogger(serviceName: string): void {
  Logger.overrideLogger(
    createNestLogger(
      createLogger(
        loggingConfig(serviceName, {
          LOG_LEVEL: process.env.LOG_LEVEL,
          NODE_ENV: process.env.NODE_ENV,
        }),
      ),
    ),
  );
}
