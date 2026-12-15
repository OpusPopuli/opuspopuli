import {
  ApolloFederationDriver,
  ApolloFederationDriverConfig,
} from '@nestjs/apollo';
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
import { LLMModule } from '@opuspopuli/llm-provider';
import depthLimit from 'graphql-depth-limit';
import { createQueryComplexityPlugin } from 'src/common/graphql/query-complexity.plugin';

import { KnowledgeModule } from './domains/knowledge.module';
import { PersonalizedFeedModule } from './domains/personalized-feed/personalized-feed.module';
import { PersonalizedPropositionsModule } from './domains/personalized-propositions/personalized-propositions.module';
import { BriefingSummaryModule } from './domains/briefing-summary/briefing-summary.module';
import { PersonalizedRepsModule } from './domains/personalized-reps/personalized-reps.module';
import { KnowledgeModelDigestRelabelService } from './domains/model-digest-relabel.service';

import configuration from 'src/config';
import relationaldbConfig from 'src/config/relationaldb.config';
import { knowledgeValidationSchema } from 'src/config/env.validation';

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

/**
 * Knowledge App Module
 *
 * Handles semantic search and RAG operations.
 * Uses pgvector for vector storage and embeddings for text processing.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      load: [configuration, relationaldbConfig],
      validationSchema: knowledgeValidationSchema,
      validationOptions: { abortEarly: false },
      isGlobal: true,
    }),
    LoggingModule.forRootAsync(createLoggingConfig('knowledge-service')),
    ThrottlerModule.forRoot(throttlerModuleOptions(THROTTLER_CONFIG)),
    DbModule.forRoot(),
    AuditModule.forRoot(),
    GraphQLModule.forRoot<ApolloFederationDriverConfig>({
      driver: ApolloFederationDriver,
      autoSchemaFile: { path: 'knowledge-schema.gql', federation: 2 },
      plugins: [
        ...createSubgraphPlugins('knowledge-service'),
        createQueryComplexityPlugin(),
      ],
      validationRules: [depthLimit(10)],
      introspection: GRAPHQL_INTROSPECTION_ENABLED,
      context: ({ req, res }: { req: unknown; res: unknown }) => ({ req, res }),
    }),
    CaslModule.forRoot(),
    KnowledgeModule,
    PersonalizedFeedModule,
    PersonalizedPropositionsModule,
    PersonalizedRepsModule,
    BriefingSummaryModule,
    // For the digest relabel (#1591) — the same instance the domain modules use.
    LLMModule,
    HealthModule.forRoot({
      serviceName: 'knowledge-service',
      hasDatabase: true,
    }),
    MetricsModule.forRoot({ serviceName: 'knowledge-service' }),
  ],
  providers: [...SHARED_PROVIDERS, KnowledgeModelDigestRelabelService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      // SECURITY: Validate HMAC signature from API Gateway
      // Only requests signed by the gateway are accepted
      // @see https://github.com/OpusPopuli/opuspopuli/issues/185
      .apply(HMACMiddleware, LoggerMiddleware)
      .exclude(
        // Health endpoints are excluded from HMAC validation for Kubernetes probes
        { path: 'health', method: RequestMethod.GET },
        { path: 'health/live', method: RequestMethod.GET },
        { path: 'health/ready', method: RequestMethod.GET },
        // Metrics endpoint excluded for Prometheus scraping
        { path: 'metrics', method: RequestMethod.GET },
      )
      .forRoutes({ path: '*', method: RequestMethod.ALL });
  }
}
