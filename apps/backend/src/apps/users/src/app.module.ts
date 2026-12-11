import {
  ApolloFederationDriver,
  ApolloFederationDriverConfig,
} from '@nestjs/apollo';
import { ScheduleModule } from '@nestjs/schedule';
import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GraphQLModule } from '@nestjs/graphql';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggingModule } from '@opuspopuli/logging-provider';
import { SecretsModule } from '@opuspopuli/secrets-provider';
import depthLimit from 'graphql-depth-limit';
import { createQueryComplexityPlugin } from 'src/common/graphql/query-complexity.plugin';

import { AuthModule } from './domains/auth/auth.module';
import { UsersModule } from './domains/user/users.module';
import { ProfileModule } from './domains/profile/profile.module';
import { PersonalizationModule } from './domains/personalization/personalization.module';
import { ActivityModule } from './domains/activity/activity.module';
import { EmailDomainModule } from './domains/email/email.module';

import configuration from 'src/config';
import relationaldbConfig from 'src/config/relationaldb.config';
import authThrottleConfig from 'src/config/auth-throttle.config';
import webauthnConfig from 'src/config/webauthn.config';
import { authConfig } from '@opuspopuli/config-provider';
import { usersValidationSchema } from 'src/config/env.validation';

import { LoggerMiddleware } from 'src/common/middleware/logger.middleware';
import { HMACMiddleware } from 'src/common/middleware/hmac.middleware';
import {
  THROTTLER_CONFIG,
  throttlerModuleOptions,
  SHARED_PROVIDERS,
  GRAPHQL_INTROSPECTION_ENABLED,
  createLoggingConfig,
  createSubgraphPlugins,
} from 'src/common/config/shared-app.config';
import { DbModule } from 'src/db/db.module';
import { AuditModule } from 'src/common/audit/audit.module';
import { CaslModule } from 'src/permissions/casl.module';
import { HealthModule } from 'src/common/health';
import { MetricsModule } from 'src/common/metrics';

@Module({
  imports: [
    ConfigModule.forRoot({
      // webauthnConfig is load-bearing, not incidental: PasskeyService reads
      // `webauthn.*` and THROWS in production when rpId/origin are absent.
      // Without it registered here those lookups return undefined however the
      // environment is set, so the users service cannot start in production at
      // all — which is exactly what happened on 2026-08-13.
      load: [
        configuration,
        relationaldbConfig,
        authThrottleConfig,
        authConfig,
        webauthnConfig,
      ],
      validationSchema: usersValidationSchema,
      validationOptions: { abortEarly: false },
      isGlobal: true,
    }),
    LoggingModule.forRootAsync(createLoggingConfig('users-service')),
    SecretsModule,
    ThrottlerModule.forRoot(throttlerModuleOptions(THROTTLER_CONFIG)),
    DbModule.forRoot(),
    // BoundaryLinkService links addresses to newly loaded maps (#1494).
    ScheduleModule.forRoot(),
    AuditModule.forRoot(),
    GraphQLModule.forRoot<ApolloFederationDriverConfig>({
      driver: ApolloFederationDriver,
      autoSchemaFile: { path: 'schema.gql', federation: 2 },
      plugins: [
        ...createSubgraphPlugins('users-service'),
        createQueryComplexityPlugin(),
      ],
      validationRules: [depthLimit(10)],
      introspection: GRAPHQL_INTROSPECTION_ENABLED,
      // Pass request/response to GraphQL context for guards to access headers
      context: ({ req, res }: { req: unknown; res: unknown }) => ({ req, res }),
    }),
    CaslModule.forRoot(),
    UsersModule,
    AuthModule,
    ProfileModule,
    PersonalizationModule,
    ActivityModule,
    EmailDomainModule,
    HealthModule.forRoot({ serviceName: 'users-service', hasDatabase: true }),
    MetricsModule.forRoot({ serviceName: 'users-service' }),
  ],
  providers: SHARED_PROVIDERS,
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      // SECURITY: Validate HMAC signature from API Gateway
      // Only requests signed by the gateway are accepted
      // @see https://github.com/OpusPopuli/opuspopuli/issues/185
      .apply(HMACMiddleware, LoggerMiddleware)
      .exclude(
        // Health and metrics endpoints are excluded from HMAC validation for Kubernetes probes
        { path: 'health', method: RequestMethod.GET },
        { path: 'health/live', method: RequestMethod.GET },
        { path: 'health/ready', method: RequestMethod.GET },
        { path: 'metrics', method: RequestMethod.GET },
      )
      .forRoutes({ path: '*', method: RequestMethod.ALL });
  }
}
