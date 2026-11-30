import { resolveRequestUser } from '../utils/request-user';
import { maskIpAddress } from '../utils/pii-masker';
import {
  Injectable,
  ExecutionContext,
  CanActivate,
  UnauthorizedException,
  Optional,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GqlExecutionContext, type GqlContextType } from '@nestjs/graphql';
import { randomUUID } from 'node:crypto';
import { isLoggedIn } from 'src/common/auth/jwt.strategy';
import { IS_PUBLIC_KEY } from 'src/common/decorators/public.decorator';
import { AuditLogService } from 'src/common/services/audit-log.service';
import { AuditAction } from 'src/common/enums/audit-action.enum';
import { resolveClientIp } from 'src/common/utils/client-ip';

/**
 * Apollo Federation and GraphQL introspection field names.
 * These are allowed without user authentication when the request comes
 * from a trusted source (HMAC-authenticated API Gateway).
 *
 * - __schema, __type: Standard GraphQL introspection
 * - _service: Apollo Federation service discovery
 * - _entities: Apollo Federation entity resolution
 */
const FEDERATION_INTROSPECTION_FIELDS = new Set([
  '__schema',
  '__type',
  '_service',
  '_entities',
]);

/**
 * Global authentication guard for GraphQL operations.
 *
 * SECURITY: Implements "deny by default" - all operations require authentication
 * unless explicitly marked with @Public() decorator.
 *
 * This guard checks request.user which is populated by the AuthMiddleware
 * after JWT validation via Passport.js. It does NOT trust headers that
 * could be spoofed by clients.
 *
 * Federation/introspection queries are allowed from HMAC-authenticated
 * sources (API Gateway) to support Apollo Federation schema composition.
 *
 * @see https://github.com/OpusPopuli/opuspopuli/issues/183
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly auditLogService?: AuditLogService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // This guard governs GraphQL operations only (see class docstring). It is
    // registered as a global APP_GUARD, so it also fires on the gateway's REST
    // routes — /metrics (Prometheus scrape), /health, /api/csrf. Those are
    // protected by CsrfMiddleware/AuthMiddleware and their own controllers; a
    // non-GraphQL request has no GraphQL context or user, so the checks below
    // would deny it — e.g. a 403 on every Prometheus scrape of /metrics. Defer
    // to the REST layer for anything that isn't a GraphQL operation.
    //
    // NOTE: this keys off the execution-context TYPE, not the URL. Our GraphQL
    // endpoint is `POST /api` (not /graphql); it executes in the 'graphql'
    // context, so it does NOT short-circuit here and stays fully guarded. Only
    // true REST requests ('http' context) are deferred. `/api/csrf` is REST.
    if (context.getType<GqlContextType>() !== 'graphql') {
      return true;
    }

    // Check if the endpoint is marked as public
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const ctx = GqlExecutionContext.create(context);
    const request = ctx.getContext().req;
    const info = ctx.getInfo();

    // Allow federation/introspection queries from HMAC-authenticated sources
    // These are internal queries from the API Gateway for schema composition
    const hasHmacAuth = request?.headers?.['x-hmac-auth'];
    const fieldName = info?.fieldName;
    if (fieldName && FEDERATION_INTROSPECTION_FIELDS.has(fieldName)) {
      if (hasHmacAuth) {
        return true;
      }
    }

    // SECURITY: request.user (AuthMiddleware/Passport) or the gateway's
    // HMAC-authenticated forwarded user. Shared helper — three guards carried
    // private copies of this block until the one that DIDN'T broke the whole
    // documents surface.
    const user = resolveRequestUser(request);

    // No authenticated user - deny access
    if (!user || !isLoggedIn(user)) {
      // Audit: Authorization denied - unauthenticated access attempt
      // @see https://github.com/OpusPopuli/opuspopuli/issues/191
      this.auditLogService?.logSync({
        requestId: randomUUID(),
        serviceName: 'auth-guard',
        action: AuditAction.AUTHORIZATION_DENIED,
        success: false,
        resolverName: info?.fieldName,
        operationType: info?.parentType?.name?.toLowerCase() as
          | 'query'
          | 'mutation'
          | 'subscription',
        ipAddress: resolveClientIp(request?.headers, request?.ip),
        userAgent:
          request?.headers?.['x-original-user-agent'] ||
          request?.headers?.['user-agent'],
        errorMessage: 'Unauthenticated access attempt',
      });

      this.logger.warn(
        `Unauthenticated access attempt to ${info?.fieldName || 'unknown'} from IP: ${request?.ip ? maskIpAddress(request.ip) : 'unknown'}`,
      );
      // No valid user: this is UNAUTHENTICATED (not signed in), NOT FORBIDDEN.
      // The two were conflated — a `return false` becomes a ForbiddenException,
      // so a genuinely-expired session and a real authorization denial both
      // reached the client as FORBIDDEN, and the frontend logged the user out
      // on either. Authorization denials below keep returning false (=>
      // FORBIDDEN); only 'not signed in' throws here.
      throw new UnauthorizedException('Authentication required');
    }

    return true;
  }
}
