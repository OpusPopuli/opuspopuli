import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createClient, SupabaseClient, type User } from "@supabase/supabase-js";
import * as nodemailer from "nodemailer";
import {
  IAuthProvider,
  IAuthResult,
  IRegisterUserInput,
  AuthError,
  CircuitBreakerManager,
  createCircuitBreaker,
  DEFAULT_CIRCUIT_CONFIGS,
  CircuitBreakerHealth,
} from "@opuspopuli/common";

/** 4xx statuses that mean "try again", not "no": a timeout, a rate limit. */
const RETRYABLE_CLIENT_STATUSES = new Set([408, 429]);

/** Users asked for per `listUsers` page; the loop follows `nextPage` either way. */
const USER_LOOKUP_PAGE_SIZE = 1000;
/** Pages a lookup reads before giving up: a million accounts. */
const USER_LOOKUP_MAX_PAGES = 1000;

/**
 * Whether an error means Supabase Auth itself is failing, and so counts
 * toward opening the circuit. A refusal of the request — a wrong password, a
 * duplicate email, a revoked refresh token — is Supabase working: counting
 * those let five wrong passwords shut sign-in off for every user.
 */
export function isAuthServiceFailure(error: Error): boolean {
  if (error instanceof AuthError && error.code === "REFRESH_TOKEN_INVALID") {
    return false;
  }
  const cause = error instanceof AuthError ? error.cause : error;
  const status = (cause as { status?: unknown } | undefined)?.status;
  if (typeof status !== "number") return true;
  const refused =
    status >= 400 && status < 500 && !RETRYABLE_CLIENT_STATUSES.has(status);
  return !refused;
}

/**
 * Supabase configuration interface
 */
interface ISupabaseAuthConfig {
  url: string;
  anonKey: string;
  serviceRoleKey?: string;
}

/**
 * SMTP configuration for sending magic link emails directly.
 * Bypasses GoTrue's signInWithOtp which forces PKCE flow.
 */
interface ISmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  fromEmail: string;
  secure: boolean;
}

/**
 * Supabase Auth Provider
 *
 * Implements authentication operations using Supabase Auth (GoTrue).
 * Provides passwordless auth via Passkeys, Magic Links, and password fallback.
 *
 * Requires:
 * - SUPABASE_URL: The Supabase project URL
 * - SUPABASE_ANON_KEY: The anonymous key for client operations
 * - SUPABASE_SERVICE_ROLE_KEY: The service role key for admin operations (optional but recommended)
 */
@Injectable()
export class SupabaseAuthProvider implements IAuthProvider {
  private readonly logger = new Logger(SupabaseAuthProvider.name, {
    timestamp: true,
  });
  private readonly supabase: SupabaseClient;
  private readonly config: ISupabaseAuthConfig;
  private readonly smtpConfig: ISmtpConfig;
  private readonly smtpTransporter: nodemailer.Transporter;
  private readonly frontendUrl: string;
  private readonly circuitBreaker: CircuitBreakerManager;

  constructor(private readonly configService: ConfigService) {
    const url = configService.get<string>("supabase.url");
    const anonKey = configService.get<string>("supabase.anonKey");
    const serviceRoleKey = configService.get<string>("supabase.serviceRoleKey");

    if (!url || !anonKey) {
      throw new AuthError(
        "Supabase configuration is missing url or anonKey",
        "CONFIG_ERROR",
      );
    }

    this.config = {
      url,
      anonKey,
      serviceRoleKey,
    };

    // Use service role key for admin operations if available
    this.supabase = createClient(url, serviceRoleKey || anonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    // SMTP config for sending magic link emails directly.
    // We bypass GoTrue's signInWithOtp because it forces PKCE flow,
    // which requires the code_verifier from the originating browser session.
    // Instead, we use admin.generateLink() + nodemailer to send non-PKCE links.
    this.smtpConfig = {
      host: configService.get<string>("smtp.host") || "inbucket",
      port: configService.get<number>("smtp.port") || 2500,
      user: configService.get<string>("smtp.user") || "",
      pass: configService.get<string>("smtp.pass") || "",
      fromEmail:
        configService.get<string>("smtp.fromEmail") ||
        "noreply@opuspopuli.local",
      secure: (configService.get<number>("smtp.port") || 2500) === 465,
    };

    this.frontendUrl =
      configService.get<string>("FRONTEND_URL") || "http://localhost:3200";

    const smtpAuth =
      this.smtpConfig.user && this.smtpConfig.pass
        ? { user: this.smtpConfig.user, pass: this.smtpConfig.pass }
        : undefined;

    this.smtpTransporter = nodemailer.createTransport({
      host: this.smtpConfig.host,
      port: this.smtpConfig.port,
      secure: this.smtpConfig.secure,
      auth: smtpAuth,
    });

    // Initialize circuit breaker for Supabase calls
    this.circuitBreaker = createCircuitBreaker({
      ...DEFAULT_CIRCUIT_CONFIGS.supabase,
      isFailure: isAuthServiceFailure,
    });

    // Log circuit state changes
    this.circuitBreaker.addListener((event) => {
      switch (event) {
        case "break":
          this.logger.warn(
            `Circuit breaker OPENED for Supabase Auth - service unavailable`,
          );
          break;
        case "reset":
          this.logger.log(
            `Circuit breaker RESET for Supabase Auth - service recovered`,
          );
          break;
        case "half_open":
          this.logger.log(
            `Circuit breaker HALF-OPEN for Supabase Auth - testing recovery`,
          );
          break;
      }
    });

    this.logger.log(`SupabaseAuthProvider initialized for: ${url}`);
  }

  getName(): string {
    return "SupabaseAuthProvider";
  }

  /**
   * Convert a Supabase session to IAuthResult
   */
  private sessionToAuthResult(session: {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  }): IAuthResult {
    return {
      accessToken: session.access_token,
      idToken: session.access_token, // Supabase uses access token for both
      refreshToken: session.refresh_token || "",
      expiresIn: session.expires_in,
    };
  }

  async registerUser(input: IRegisterUserInput): Promise<string> {
    // Wrap with circuit breaker protection
    return this.circuitBreaker.execute(async () => {
      try {
        // Build user metadata including username and custom attributes
        const userMetadata: Record<string, string> = {
          username: input.username,
        };

        if (input.attributes) {
          for (const [key, value] of Object.entries(input.attributes)) {
            // Remove "custom:" prefix if present (Supabase doesn't use it)
            const cleanKey = key.startsWith("custom:") ? key.slice(7) : key;
            userMetadata[cleanKey] = value;
          }
        }

        const { data, error } = await this.supabase.auth.admin.createUser({
          email: input.email,
          password: input.password,
          email_confirm: false,
          user_metadata: userMetadata,
        });

        if (error) {
          throw error;
        }

        this.logger.log(`User registered: ${input.username}`);
        return data.user?.id || "unknown";
      } catch (error) {
        this.logger.error(
          `Error registering user: ${(error as Error).message}`,
        );
        throw new AuthError(
          `Failed to register user ${input.username}`,
          "REGISTER_ERROR",
          error as Error,
        );
      }
    });
  }

  async authenticateUser(
    email: string,
    password: string,
  ): Promise<IAuthResult> {
    // Wrap with circuit breaker protection
    return this.circuitBreaker.execute(async () => {
      try {
        const { data, error } = await this.supabase.auth.signInWithPassword({
          email,
          password,
        });

        if (error) {
          throw error;
        }

        this.logger.log(`User authenticated: ${data.user?.id}`);
        return data.session
          ? this.sessionToAuthResult(data.session)
          : {
              accessToken: "",
              idToken: "",
              refreshToken: "",
              expiresIn: undefined,
            };
      } catch (error) {
        this.logger.error(
          `Error authenticating user: ${(error as Error).message}`,
        );
        throw new AuthError(
          "Failed to authenticate user",
          "AUTH_ERROR",
          error as Error,
        );
      }
    });
  }

  async confirmUser(username: string): Promise<void> {
    try {
      // First, find the user by username (stored in user_metadata)
      const userId = await this.getUserIdByUsername(username);

      if (!userId) {
        throw new Error("User not found");
      }

      // Confirm the user by setting email_confirmed_at
      const { error } = await this.supabase.auth.admin.updateUserById(userId, {
        email_confirm: true,
      });

      if (error) {
        throw error;
      }

      this.logger.log("User confirmed");
    } catch (error) {
      this.logger.error(`Error confirming user: ${(error as Error).message}`);
      throw new AuthError(
        "Failed to confirm user",
        "CONFIRM_ERROR",
        error as Error,
      );
    }
  }

  async deleteUser(username: string): Promise<boolean> {
    try {
      const userId = await this.getUserIdByUsername(username);

      if (!userId) {
        throw new Error("User not found");
      }

      const { error } = await this.supabase.auth.admin.deleteUser(userId);

      if (error) {
        throw error;
      }

      this.logger.log("User deleted");
      return true;
    } catch (error) {
      this.logger.error(`Error deleting user: ${(error as Error).message}`);
      throw new AuthError(
        "Failed to delete user",
        "DELETE_ERROR",
        error as Error,
      );
    }
  }

  /**
   * Resolve a user's ID and their current app_metadata roles.
   * Shared by addToGroup() and removeFromGroup() to avoid duplicating
   * the identical getUserIdByUsername + getUserById + role-extract block.
   */
  private async resolveUserRoles(username: string): Promise<{
    userId: string;
    currentRoles: string[];
    appMetadata: Record<string, unknown>;
  }> {
    const userId = await this.getUserIdByUsername(username);

    if (!userId) {
      throw new Error("User not found");
    }

    const { data: userData, error: getUserError } =
      await this.supabase.auth.admin.getUserById(userId);

    if (getUserError) {
      throw getUserError;
    }

    const currentRoles: string[] =
      (userData.user?.app_metadata?.roles as string[]) || [];
    const appMetadata: Record<string, unknown> =
      (userData.user?.app_metadata as Record<string, unknown>) || {};

    return { userId, currentRoles, appMetadata };
  }

  async addToGroup(username: string, group: string): Promise<void> {
    try {
      const { userId, currentRoles, appMetadata } =
        await this.resolveUserRoles(username);

      // Add new group if not already present
      if (!currentRoles.includes(group)) {
        const { error } = await this.supabase.auth.admin.updateUserById(
          userId,
          {
            app_metadata: {
              ...appMetadata,
              roles: [...currentRoles, group],
            },
          },
        );

        if (error) {
          throw error;
        }
      }

      this.logger.log(`User added to group ${group}`);
    } catch (error) {
      this.logger.error(
        `Error adding user to group: ${(error as Error).message}`,
      );
      throw new AuthError(
        `Failed to add user to group ${group}`,
        "ADD_GROUP_ERROR",
        error as Error,
      );
    }
  }

  async removeFromGroup(username: string, group: string): Promise<void> {
    try {
      const { userId, currentRoles, appMetadata } =
        await this.resolveUserRoles(username);

      const newRoles = currentRoles.filter((r) => r !== group);

      const { error } = await this.supabase.auth.admin.updateUserById(userId, {
        app_metadata: {
          ...appMetadata,
          roles: newRoles,
        },
      });

      if (error) {
        throw error;
      }

      this.logger.log(`User removed from group ${group}`);
    } catch (error) {
      this.logger.error(
        `Error removing user from group: ${(error as Error).message}`,
      );
      throw new AuthError(
        `Failed to remove user from group ${group}`,
        "REMOVE_GROUP_ERROR",
        error as Error,
      );
    }
  }

  async changePassword(
    accessToken: string,
    _currentPassword: string,
    newPassword: string,
  ): Promise<boolean> {
    try {
      // Create a client with the user's access token
      const userClient = createClient(this.config.url, this.config.anonKey, {
        global: {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      });

      const { error } = await userClient.auth.updateUser({
        password: newPassword,
      });

      if (error) {
        throw error;
      }

      this.logger.log("Password changed successfully");
      return true;
    } catch (error) {
      this.logger.error(`Error changing password: ${(error as Error).message}`);
      throw new AuthError(
        "Failed to change password",
        "CHANGE_PASSWORD_ERROR",
        error as Error,
      );
    }
  }

  async forgotPassword(username: string): Promise<boolean> {
    try {
      // In Supabase, forgotPassword uses email, so we need to find the email
      // If username is already an email, use it directly
      const email = username.includes("@")
        ? username
        : await this.getEmailByUsername(username);

      if (!email) {
        throw new Error("User not found");
      }

      const { error } = await this.supabase.auth.resetPasswordForEmail(email);

      if (error) {
        throw error;
      }

      this.logger.log("Forgot password initiated");
      return true;
    } catch (error) {
      this.logger.error(
        `Error initiating forgot password: ${(error as Error).message}`,
      );
      throw new AuthError(
        "Failed to initiate forgot password",
        "FORGOT_PASSWORD_ERROR",
        error as Error,
      );
    }
  }

  async confirmForgotPassword(
    username: string,
    password: string,
    confirmationCode: string,
  ): Promise<boolean> {
    try {
      // Get email for the username
      const email = username.includes("@")
        ? username
        : await this.getEmailByUsername(username);

      if (!email) {
        throw new Error("User not found");
      }

      // Verify the OTP token
      const { data, error: verifyError } = await this.supabase.auth.verifyOtp({
        email,
        token: confirmationCode,
        type: "recovery",
      });

      if (verifyError) {
        throw verifyError;
      }

      // Update the password using the session from OTP verification
      if (data.session) {
        const userClient = createClient(this.config.url, this.config.anonKey, {
          global: {
            headers: {
              Authorization: `Bearer ${data.session.access_token}`,
            },
          },
        });

        const { error: updateError } = await userClient.auth.updateUser({
          password,
        });

        if (updateError) {
          throw updateError;
        }
      }

      this.logger.log("Password reset confirmed");
      return true;
    } catch (error) {
      this.logger.error(
        `Error confirming forgot password: ${(error as Error).message}`,
      );
      throw new AuthError(
        "Failed to confirm forgot password",
        "CONFIRM_FORGOT_PASSWORD_ERROR",
        error as Error,
      );
    }
  }

  /**
   * Generate a GoTrue action link and send it via SMTP.
   * Shared by sendMagicLink() and registerWithMagicLink() to avoid
   * duplicating the identical generateLink→sendMagicLinkEmail→error-map block.
   */
  private async generateAndSendLink(
    type: "magiclink" | "signup",
    email: string,
    redirectTo: string,
    isRegistration: boolean,
    errorCode: string,
    logLabel: string,
  ): Promise<boolean> {
    try {
      const linkParams =
        type === "signup"
          ? {
              type: "signup" as const,
              email,
              password: crypto.randomUUID(),
              options: { redirectTo },
            }
          : {
              type: "magiclink" as const,
              email,
              options: { redirectTo },
            };

      const { data, error } =
        await this.supabase.auth.admin.generateLink(linkParams);

      if (error) {
        throw error;
      }

      if (!data.properties?.action_link) {
        throw new Error(
          isRegistration
            ? "Failed to generate registration link"
            : "Failed to generate magic link",
        );
      }

      await this.sendMagicLinkEmail(
        email,
        data.properties.action_link,
        isRegistration,
      );

      this.logger.log(`${logLabel}: ${data.user?.id}`);
      return true;
    } catch (error) {
      this.logger.error(
        `Error ${logLabel.toLowerCase()}: ${(error as Error).message}`,
      );
      throw new AuthError(
        `Failed to ${logLabel.toLowerCase()}`,
        errorCode,
        error as Error,
      );
    }
  }

  /**
   * Send a magic link for passwordless authentication.
   *
   * Uses admin.generateLink() + nodemailer instead of signInWithOtp because
   * Supabase JS v2's signInWithOtp always uses PKCE flow, which requires
   * the code_verifier from the originating browser session. Since the backend
   * sends the email (not the browser), PKCE tokens can never be exchanged.
   *
   * admin.generateLink() produces a non-PKCE hashed token that GoTrue's
   * /verify endpoint processes with implicit flow (hash fragment redirect).
   */
  async sendMagicLink(email: string, redirectTo?: string): Promise<boolean> {
    const callbackUrl = redirectTo || `${this.frontendUrl}/auth/callback`;
    return this.generateAndSendLink(
      "magiclink",
      email,
      callbackUrl,
      false,
      "MAGIC_LINK_ERROR",
      "Magic link sent",
    );
  }

  /**
   * Verify a magic link token and return auth tokens
   */
  async verifyMagicLink(email: string, token: string): Promise<IAuthResult> {
    try {
      const { data, error } = await this.supabase.auth.verifyOtp({
        email,
        token,
        type: "email",
      });

      if (error) {
        throw error;
      }

      if (!data.session) {
        throw new Error("No session returned from magic link verification");
      }

      this.logger.log(`Magic link verified for: ${data.user?.id}`);
      return this.sessionToAuthResult(data.session);
    } catch (error) {
      this.logger.error(
        `Error verifying magic link: ${(error as Error).message}`,
      );
      throw new AuthError(
        "Failed to verify magic link",
        "MAGIC_LINK_VERIFY_ERROR",
        error as Error,
      );
    }
  }

  /**
   * Register a new user with magic link (passwordless registration).
   *
   * Uses admin.generateLink() with type "signup" to create the user in GoTrue
   * and generate a non-PKCE verification link, then sends the email directly.
   */
  async registerWithMagicLink(
    email: string,
    redirectTo?: string,
  ): Promise<boolean> {
    const callbackUrl = redirectTo || `${this.frontendUrl}/auth/callback`;
    return this.generateAndSendLink(
      "signup",
      email,
      callbackUrl,
      true,
      "REGISTER_MAGIC_LINK_ERROR",
      "Registration magic link sent",
    );
  }

  /**
   * Create a session for a verified user (used after passkey authentication)
   * Uses admin.generateLink to create a magic link token, then verifies it to get a session
   */
  async createSessionForUser(email: string): Promise<IAuthResult> {
    try {
      // Generate a magic link using admin API (doesn't send email)
      const { data: linkData, error: linkError } =
        await this.supabase.auth.admin.generateLink({
          type: "magiclink",
          email,
        });

      if (linkError) {
        throw linkError;
      }

      if (!linkData.properties?.hashed_token) {
        throw new Error("Failed to generate magic link token");
      }

      // The hashed_token from generateLink can be used directly with verifyOtp
      // to create a session without sending an email
      const { data, error } = await this.supabase.auth.verifyOtp({
        email,
        token: linkData.properties.hashed_token,
        type: "email",
      });

      if (error) {
        throw error;
      }

      if (!data.session) {
        throw new Error("No session returned from token verification");
      }

      this.logger.log(`Session created for verified user: ${data.user?.id}`);
      return this.sessionToAuthResult(data.session);
    } catch (error) {
      this.logger.error(
        `Error creating session for user: ${(error as Error).message}`,
      );
      throw new AuthError(
        "Failed to create session",
        "CREATE_SESSION_ERROR",
        error as Error,
      );
    }
  }

  /**
   * Validate a Supabase access token and return the user's email.
   * Uses supabase.auth.getUser() to verify the token server-side.
   */
  async validateAccessToken(accessToken: string): Promise<string> {
    try {
      const { data, error } = await this.supabase.auth.getUser(accessToken);

      if (error) {
        throw error;
      }

      if (!data.user?.email) {
        throw new Error("No email found in token");
      }

      this.logger.log(`Access token validated for user: ${data.user.id}`);
      return data.user.email;
    } catch (error) {
      this.logger.error(
        `Error validating access token: ${(error as Error).message}`,
      );
      throw new AuthError(
        "Invalid or expired access token",
        "INVALID_ACCESS_TOKEN",
        error as Error,
      );
    }
  }

  /**
   * Redeem a refresh token for a new session.
   *
   * GoTrue ROTATES on redemption: the token that comes back is not the one
   * passed in, and the old one stops working once its reuse interval lapses.
   * Callers must persist the returned refreshToken. GoTrue's reuse interval is
   * also what lets two browser tabs redeem the same token near-simultaneously
   * without one of them being logged out, so this deliberately does not add
   * reuse detection of its own on top of it.
   *
   * SECURITY: never log the token, in whole or in part. The only identifier
   * that reaches the log here is the user id GoTrue returns.
   */
  async refreshSession(refreshToken: string): Promise<IAuthResult> {
    // Reject locally rather than spending a network call — and, more to the
    // point, rather than tripping the circuit breaker on input we already know
    // is unusable.
    if (!refreshToken?.trim()) {
      throw new AuthError("Refresh token is missing", "REFRESH_TOKEN_INVALID");
    }

    return this.circuitBreaker.execute(async () => {
      let session: {
        access_token: string;
        refresh_token?: string;
        expires_in?: number;
      } | null = null;
      let userId: string | undefined;
      try {
        const { data, error } = await this.supabase.auth.refreshSession({
          refresh_token: refreshToken,
        });
        if (error) {
          throw error;
        }
        session = data?.session ?? null;
        userId = data?.user?.id;
      } catch (error) {
        // A 4xx means GoTrue considered the grant itself bad — expired,
        // revoked, or already redeemed. That is terminal for this session and
        // the caller should revoke rather than retry. Anything else (5xx,
        // socket failure) is an availability problem: a different code, so the
        // caller can tell "sign in again" from "try again".
        //
        // 408 and 429 are the exceptions. They are 4xx by number but say
        // nothing about the token — treating a rate-limit as terminal would
        // revoke a valid session and sign the user out under load, which is
        // the very failure this whole change exists to remove.
        const status = (error as { status?: number }).status;
        const RETRYABLE_4XX = new Set([408, 429]);
        const isRejected =
          typeof status === "number" &&
          status >= 400 &&
          status < 500 &&
          !RETRYABLE_4XX.has(status);

        this.logger.error(
          `Error refreshing session: ${(error as Error).message}`,
        );
        throw new AuthError(
          isRejected
            ? "Refresh token is invalid, expired, or already used"
            : "Failed to refresh session",
          isRejected ? "REFRESH_TOKEN_INVALID" : "REFRESH_ERROR",
          error as Error,
        );
      }

      // A 200 with no session is not success. Treated as a rejected grant
      // because that is what it means in practice, and because falling through
      // would hand the caller an IAuthResult full of empty strings.
      if (!session) {
        this.logger.error("Refresh returned no session");
        throw new AuthError(
          "Refresh token is invalid, expired, or already used",
          "REFRESH_TOKEN_INVALID",
        );
      }

      this.logger.log(`Session refreshed for user: ${userId ?? "unknown"}`);
      return this.sessionToAuthResult(session);
    });
  }

  /**
   * Revoke a session at GoTrue, so its refresh token stops working.
   *
   * Logout previously only deactivated our own `user_sessions` rows and
   * cleared cookies. GoTrue was never told, so the refresh token it issued
   * stayed valid for its full 7 days — a logged-out session that anyone
   * holding that token could still redeem. Verified in production: a refresh
   * token minted at 15:12 was still `revoked=f` after a successful logout 21
   * seconds later.
   *
   * Scoped to THIS session, not the user's other devices. Logging out of one
   * browser must not sign you out of your phone.
   *
   * Never throws. The caller's next action is to clear cookies and it must
   * happen regardless — a GoTrue outage that blocked sign-out would leave the
   * user authenticated on the device in front of them, trading a credential
   * they cannot see for one they can.
   */
  async signOut(accessToken: string): Promise<void> {
    if (!accessToken?.trim()) return;

    try {
      // admin.signOut revokes by access token without disturbing the
      // client-level session this provider instance holds, which is shared
      // across requests and must not be mutated by one user's logout.
      const { error } = await this.supabase.auth.admin.signOut(
        accessToken,
        "local",
      );
      if (error) throw error;
    } catch (error) {
      this.logger.error(
        `Failed to revoke session at provider: ${(error as Error).message}`,
      );
      // Deliberately swallowed — see the contract on IAuthProvider.signOut.
    }
  }

  /**
   * Send a magic link email via SMTP.
   */
  private async sendMagicLinkEmail(
    email: string,
    actionLink: string,
    isRegistration = false,
  ): Promise<void> {
    // Registration sends ONE email, not two.
    //
    // A separate "Welcome to Opus Populi!" used to go out alongside this from
    // AuthService.registerWithMagicLink, so every new user received two mails
    // seconds apart with near-identical subjects. Worse, only this one carried
    // a working link — the other's button pointed at FRONTEND_URL, which is
    // the marketing site, so the more inviting of the two emails led away from
    // the product.
    //
    // The welcome content now lives here, on the email that has the one thing
    // the reader has to act on. Anything that cannot be acted on from an
    // unverified account stays out of it.
    const subject = isRegistration
      ? "Welcome to Opus Populi - Verify your email"
      : "Sign in to Opus Populi";

    const heading = isRegistration
      ? "Welcome to Opus Populi!"
      : "Sign in to Opus Populi";

    const message = isRegistration
      ? "You're one click from joining a community of engaged citizens. Verify your email to finish setting up your account:"
      : "Click the link below to sign in to your account:";

    // Shown to new users only. Sets expectations for what the account is for,
    // which is what the old welcome email did well and is worth keeping.
    const benefits = isRegistration
      ? `
        <p style="color: #4d4d4d; font-size: 16px; margin-top: 24px;">Once you're in, you can:</p>
        <ul style="color: #4d4d4d; font-size: 16px; line-height: 1.8; padding-left: 20px;">
          <li>Track your local representatives</li>
          <li>Stay informed on propositions and bills</li>
          <li>Engage directly with your elected officials</li>
          <li>Get updates on the issues that matter to you</li>
        </ul>`
      : "";

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #222222;">${heading}</h2>
        <p style="color: #4d4d4d; font-size: 16px;">${message}</p>
        <a href="${actionLink}" style="display: inline-block; background-color: #222222; color: white; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: 600; margin: 16px 0;">
          ${isRegistration ? "Verify Email" : "Sign In"}
        </a>${benefits}
        <p style="color: #999999; font-size: 14px; margin-top: 24px;">
          This link expires in 1 hour. If you didn't request this, you can safely ignore this email.
        </p>
      </div>
    `;

    const benefitsText = isRegistration
      ? `\n\nOnce you're in, you can:\n- Track your local representatives\n- Stay informed on propositions and bills\n- Engage directly with your elected officials\n- Get updates on the issues that matter to you`
      : "";

    await this.smtpTransporter.sendMail({
      from: this.smtpConfig.fromEmail,
      to: email,
      subject,
      html,
      text: `${heading}\n\n${message}\n\n${actionLink}${benefitsText}\n\nThis link expires in 1 hour. If you didn't request this, you can safely ignore this email.`,
    });
  }

  /**
   * A user's ID, found by their email or by the username in their metadata.
   * The account whose own email matches wins, on whatever page it is: a
   * username is set by its user, so it is used only when no email matches.
   * Emails compare without case (GoTrue stores them lower-cased); usernames
   * exactly. A lookup that fails throws; only a user who is not there is null.
   */
  private async getUserIdByUsername(username: string): Promise<string | null> {
    const email = username.toLowerCase();
    const user = await this.findAuthUser(
      (u) => u.email?.toLowerCase() === email,
      (u) => u.user_metadata?.username === username,
    );
    return user?.id ?? null;
  }

  /** A user's email, found by the username in their metadata. */
  private async getEmailByUsername(username: string): Promise<string | null> {
    const user = await this.findAuthUser(
      (u) => u.user_metadata?.username === username,
    );
    return user?.email ?? null;
  }

  /**
   * The first auth user that `matches`, reading every page (#1648); failing
   * that, the first that `fallback` matches. One call used to read only the
   * first page — 50 users — so every account past it was "not found": a
   * deletion request from user #51 failed. GoTrue has no lookup by email or
   * metadata, so the pages are read in turn until `matches` finds the user or
   * `nextPage` runs out. The cap bounds a server that keeps answering with a
   * next page.
   */
  private async findAuthUser(
    matches: (user: User) => boolean,
    fallback?: (user: User) => boolean,
  ): Promise<User | null> {
    let fallbackUser: User | null = null;
    for (let page = 1; page <= USER_LOOKUP_MAX_PAGES; page++) {
      const { data, error } = await this.supabase.auth.admin.listUsers({
        page,
        perPage: USER_LOOKUP_PAGE_SIZE,
      });
      if (error) {
        throw error;
      }
      const found = data.users.find(matches);
      if (found) return found;
      fallbackUser ??= (fallback && data.users.find(fallback)) || null;
      if (!("nextPage" in data) || !data.nextPage || data.users.length === 0) {
        return fallbackUser;
      }
    }
    throw new Error(
      `User lookup stopped after ${USER_LOOKUP_MAX_PAGES} pages of ${USER_LOOKUP_PAGE_SIZE}`,
    );
  }

  /**
   * Get circuit breaker health status
   */
  getCircuitBreakerHealth(): CircuitBreakerHealth {
    return this.circuitBreaker.getHealth();
  }
}
