import { ConsoleLogger, Logger } from "@nestjs/common";
import { createLogger } from "../src/logger";
import { createNestLogger, NestLoggerSink } from "../src/nest-logger";
import { LogLevel } from "../src/types";

/**
 * Driven through Nest's real `Logger` facade, so the argument shapes are the
 * ones Nest produces (context appended last, `[undefined]` padding on error)
 * rather than ones these tests assume.
 */
describe("createNestLogger (#1510)", () => {
  const sink = (): jest.Mocked<NestLoggerSink> => ({
    debug: jest.fn(),
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  });

  afterEach(() => {
    // `overrideLogger(true)` would leave no logger at all; restore Nest's.
    Logger.overrideLogger(new ConsoleLogger());
    jest.restoreAllMocks();
  });

  describe("reading Nest's call shape", () => {
    let target: jest.Mocked<NestLoggerSink>;

    beforeEach(() => {
      target = sink();
      Logger.overrideLogger(createNestLogger(target));
    });

    it("passes a logger's context as the context, not the message", () => {
      new Logger("AuthService").log("Magic link sent");
      expect(target.log).toHaveBeenCalledWith("Magic link sent", "AuthService");
    });

    it("folds extra arguments into the message", () => {
      new Logger("Sync").log("Synced", { bills: 3 });
      expect(target.log).toHaveBeenCalledWith("Synced { bills: 3 }", "Sync");
    });

    it("writes warn, debug and verbose at their levels", () => {
      const logger = new Logger("Sync");
      logger.warn("slow");
      logger.debug("detail");
      logger.verbose("more detail");
      expect(target.warn).toHaveBeenCalledWith("slow", "Sync");
      expect(target.debug).toHaveBeenNthCalledWith(1, "detail", "Sync");
      expect(target.debug).toHaveBeenNthCalledWith(2, "more detail", "Sync");
    });

    it("keeps an error's stack in the message, where promtail keeps it", () => {
      const err = new Error("boom");
      new Logger("Sync").error("Sync failed", err.stack);
      const [message, trace, context] = target.error.mock.calls[0];
      expect(message).toBe(`Sync failed\n${err.stack}`);
      expect(trace).toBeUndefined();
      expect(context).toBe("Sync");
    });

    it("renders an Error argument as its stack", () => {
      const err = new Error("boom");
      new Logger("Sync").error("Sync failed", err);
      expect(target.error).toHaveBeenCalledWith(
        `Sync failed ${err.stack}`,
        undefined,
        "Sync",
      );
    });

    it("writes an error with no stack as the message alone", () => {
      new Logger("Sync").error("Sync failed");
      expect(target.error).toHaveBeenCalledWith(
        "Sync failed",
        undefined,
        "Sync",
      );
    });

    it("recognises a bare stack from a logger with no context", () => {
      const err = new Error("boom");
      Logger.error("Unhandled", err.stack);
      expect(target.error).toHaveBeenCalledWith(
        `Unhandled\n${err.stack}`,
        undefined,
        undefined,
      );
    });

    it("writes fatal as an error", () => {
      new Logger("Boot").fatal("cannot start");
      expect(target.error).toHaveBeenCalledWith(
        "cannot start",
        undefined,
        "Boot",
      );
    });

    it("puts a plain string after an error on its own line, as Nest does", () => {
      // ConsoleLogger reads it as the stack slot and prints it below.
      new Logger("Sync").error("Sync failed", "upstream said no");
      expect(target.error).toHaveBeenCalledWith(
        "Sync failed\nupstream said no",
        undefined,
        "Sync",
      );
    });

    it("stays installed, and narrows, when Nest is given a level list", () => {
      // What `createApplicationContext(AppModule, { logger: [...] })` does.
      Logger.overrideLogger(["log", "warn", "error"]);
      const logger = new Logger("Script");
      logger.debug("hidden");
      logger.verbose("hidden");
      logger.log("shown");
      logger.error("shown too");
      expect(target.debug).not.toHaveBeenCalled();
      expect(target.log).toHaveBeenCalledWith("shown", "Script");
      expect(target.error).toHaveBeenCalledWith(
        "shown too",
        undefined,
        "Script",
      );
    });

    it("renders a non-string message", () => {
      new Logger("Sync").log({ phase: "bills" });
      expect(target.log).toHaveBeenCalledWith("{ phase: 'bills' }", "Sync");
    });
  });

  describe("through a real StructuredLogger", () => {
    const jsonLines = (spy: jest.SpyInstance) =>
      spy.mock.calls.map(([line]) => JSON.parse(line as string));

    it("redacts an email a Nest Logger line carries", () => {
      const out = jest.spyOn(console, "log").mockImplementation();
      Logger.overrideLogger(
        createNestLogger(
          createLogger({
            serviceName: "users-service",
            format: "json",
            redactPii: true,
          }),
        ),
      );

      new Logger("SupabaseAuthProvider").log(
        "Access token validated for user: someone@example.com",
      );

      const [entry] = jsonLines(out);
      expect(entry.message).toBe(
        "Access token validated for user: [EMAIL_REDACTED]",
      );
      expect(entry.context).toBe("SupabaseAuthProvider");
      expect(entry.level).toBe("info");
    });

    it("redacts a value that lands in the context field", () => {
      const out = jest.spyOn(console, "log").mockImplementation();
      Logger.overrideLogger(
        createNestLogger(
          createLogger({
            serviceName: "users-service",
            format: "json",
            redactPii: true,
          }),
        ),
      );

      // Contextless, so Nest reads the trailing string as the context.
      Logger.log("Sign-in", "someone@example.com");

      const [entry] = jsonLines(out);
      expect(entry.context).toBe("[EMAIL_REDACTED]");
    });

    it("redacts PII inside a folded stack trace", () => {
      const out = jest.spyOn(console, "error").mockImplementation();
      Logger.overrideLogger(
        createNestLogger(
          createLogger({
            serviceName: "users-service",
            format: "json",
            redactPii: true,
          }),
        ),
      );

      const err = new Error("no user someone@example.com");
      new Logger("Auth").error("Lookup failed", err.stack);

      const [entry] = jsonLines(out);
      expect(entry.message).toContain("Lookup failed\nError: no user");
      expect(entry.message).not.toContain("someone@example.com");
    });

    it("applies the configured level to Nest Logger lines", () => {
      const out = jest.spyOn(console, "log").mockImplementation();
      Logger.overrideLogger(
        createNestLogger(
          createLogger({
            serviceName: "region-service",
            format: "json",
            level: LogLevel.INFO,
          }),
        ),
      );

      const logger = new Logger("Sync");
      logger.debug("hidden at info");
      logger.log("shown at info");

      expect(jsonLines(out).map((e) => e.message)).toEqual(["shown at info"]);
    });
  });
});
