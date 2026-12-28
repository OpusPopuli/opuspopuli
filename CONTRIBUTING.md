# Contributing to Opus Populi

Thank you for your interest in contributing to Opus Populi! This document explains how to contribute effectively, with special attention to our **plugin architecture** for region-specific civic data.

## Table of Contents

- [Before You Open a Pull Request](#before-you-open-a-pull-request)
- [The Plugin Architecture](#the-plugin-architecture)
- [What Belongs Where](#what-belongs-where)
- [Getting Started](#getting-started)
- [Development Workflow](#development-workflow)
- [Code Standards](#code-standards)
- [Pull Request Process](#pull-request-process)
- [Community Guidelines](#community-guidelines)

## Before You Open a Pull Request

**Talk to us first.** Opus Populi is maintained by a small team, and changes to the platform are planned before code is written. That matters most in the scraping pipeline, which runs against live county and state websites.

1. **Start a conversation.** Comment on the issue you'd like to work on, or open a [Discussion](https://github.com/OpusPopuli/opuspopuli/discussions) for something new. Say what you plan to change and why.
2. **Wait for a maintainer to agree** on the approach.
3. **Then open the pull request**, linking that issue or discussion.

Pull requests that weren't discussed first will usually be closed, however good the change. It isn't a judgement of the work. It's how we keep the platform coherent.

Please don't point an automated agent at the issue list. Issues are how we plan our own work, and many are already part of work in progress. If you use AI tools to help, you are still the author: you should understand, test and be able to explain every line you submit.

**Code contributions are on hold for now.** Opus Populi is dual-licensed under AGPL-3.0 and a [commercial license](LICENSE-COMMERCIAL.md), so code contributions need a signed Contributor License Agreement (CLA). That process isn't set up yet, and until it is we can't merge code from outside contributors. Bug reports, discussion on issues, documentation feedback and region research are all welcome in the meantime.

## The Plugin Architecture

Opus Populi uses a **declarative plugin architecture** — the core platform is a single shared codebase, and region-specific civic data is configured as JSON. Region configs live in the [`opuspopuli-regions`](https://github.com/OpusPopuli/opuspopuli-regions) repo and are published as the `@opuspopuli/regions` npm package.

```
┌──────────────────────────────────────────────────────────────┐
│              CORE PLATFORM (this repository)                 │
│  Auth, AI/ML, UI, Providers, Scraping Pipeline, Infra       │
├──────────────────────────────────────────────────────────────┤
│  Region Provider (plugin loader, registry, declarative       │
│  plugin bridge) + Scraping Pipeline (AI analysis,            │
│  manifest caching, Cheerio extraction, domain mapping)       │
└──────────────────────────────────────────────────────────────┘
        ↑ loads configs from @opuspopuli/regions, syncs to DB
  ┌──────────────────────────────────────────────────────┐
  │  opuspopuli-regions repo → @opuspopuli/regions pkg    │
  │  ┌────────────┐ ┌────────────┐ ┌────────────┐        │
  │  │california  │ │texas.json  │ │new-york    │  ...   │
  │  │.json       │ │            │ │.json       │        │
  │  │ URLs +     │ │ URLs +     │ │ URLs +     │        │
  │  │ goals      │ │ goals      │ │ goals      │        │
  │  └────────────┘ └────────────┘ └────────────┘        │
  └──────────────────────────────────────────────────────┘
```

### Why This Model?

1. **No code required** — Region developers describe data sources and content goals in JSON; the AI-powered pipeline handles extraction
2. **Platform improvements benefit everyone** — Bug fixes and features ship to all regions automatically
3. **Self-healing extraction** — When websites change their layout, the pipeline re-analyzes and adapts
4. **Clean separation of concerns** — The platform knows nothing about California law; the CA config only describes where to find CA data
5. **Low barrier to entry** — Adding a new region means inserting a database row with URLs and natural language descriptions

## What Belongs Where

### Contribute to This Repo (Core Platform)

- Bug fixes in core platform code
- New authentication methods or improvements
- AI/ML pipeline enhancements
- New UI components (accessible, internationalized)
- New provider implementations (databases, LLMs, embeddings)
- Documentation improvements
- Infrastructure template improvements
- The `@opuspopuli/region-provider` package (declarative plugin system)

### Add a New Region (Declarative Config)

- Add a JSON config file to the [`opuspopuli-regions`](https://github.com/OpusPopuli/opuspopuli-regions) repo
- Describes data source URLs and content goals — no scraper code needed
- CI validates the config against the JSON Schema and checks URL connectivity
- Merging to main publishes a new version of `@opuspopuli/regions`

## Getting Started

### Prerequisites

- Node.js 20+
- pnpm 9+
- Docker and Docker Compose
- Git

### Local Development Setup

```bash
# Clone the repository
git clone https://github.com/OpusPopuli/opuspopuli.git
cd opuspopuli

# Install dependencies
pnpm install

# Start infrastructure (Supabase, Ollama, Redis, Inbucket)
docker-compose up -d

# Start development servers
pnpm dev
```

See [docs/guides/getting-started.md](docs/guides/getting-started.md) for detailed instructions.

### Adding a Region

Region-specific civic data is configured as JSON files — no scraper code needed. The scraping pipeline handles extraction automatically.

1. Add a JSON config file to the [`opuspopuli-regions`](https://github.com/OpusPopuli/opuspopuli-regions) repo (see `california.json` for an example)
2. CI validates and publishes `@opuspopuli/regions`; update the package in the monorepo
3. Restart the service — configs are auto-synced to the database
4. Enable the plugin: `UPDATE region_plugins SET enabled = true WHERE name = 'my-region';`

See the [Region Provider Guide](docs/guides/region-provider.md) for detailed instructions.

## Development Workflow

### For Platform Contributions

Agree the change with a maintainer first. See [Before You Open a Pull Request](#before-you-open-a-pull-request).

1. **Fork** the repository (if you haven't already)
2. **Create a branch** from `main`:
   ```bash
   git checkout main
   git pull upstream main
   git checkout -b feature/your-feature-name
   ```
3. **Make your changes** following our code standards
4. **Test thoroughly**:
   ```bash
   pnpm lint
   pnpm test              # Unit tests
   pnpm test:integration  # Integration tests (requires docker-compose up)
   ```
5. **Commit** using conventional commits:
   ```bash
   git commit -m "feat: add new authentication provider"
   ```
6. **Push** and create a Pull Request to `main`

### For Region Configuration

Regions are configured as declarative plugins in the database — no separate repos needed. See the [Region Provider Guide](docs/guides/region-provider.md) for details.

## Code Standards

### General

- **TypeScript**: All code must be written in TypeScript
- **ESLint**: Run `pnpm lint` before committing
- **Prettier**: Code is auto-formatted on commit
- **Tests**: Add tests for new functionality

### Accessibility

- All UI must meet **WCAG 2.2 Level AA** standards
- Test with keyboard navigation
- Use semantic HTML
- Include ARIA labels where needed

### Internationalization

- All user-facing strings must use `react-i18next`
- Add translations to `locales/en/` and `locales/es/`

### Commit Messages

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add passkey authentication
fix: resolve login redirect issue
docs: update getting started guide
chore: update dependencies
refactor: simplify auth flow
test: add profile completion tests
```

## Pull Request Process

1. **Link the issue or discussion** where the change was agreed
2. **Fill out the PR template** completely
3. **Ensure CI passes**: Lint, tests, and build must succeed
4. **Request review**: PRs require owner approval (see CODEOWNERS)
5. **Address feedback**: Respond to review comments promptly
6. **Squash and merge**: Maintainers will merge approved PRs

### PR Requirements

- [ ] Follows code standards
- [ ] Tests pass (`pnpm test`)
- [ ] Linting passes (`pnpm lint`)
- [ ] Documentation updated (if applicable)
- [ ] Accessibility verified (for UI changes)
- [ ] Contains platform code only (not region-specific)

## Community Guidelines

- Be respectful and inclusive
- Follow our [Code of Conduct](CODE_OF_CONDUCT.md)
- Report security issues privately (see [SECURITY.md](SECURITY.md))
- Ask questions in [GitHub Discussions](https://github.com/OpusPopuli/opuspopuli/discussions)

## Getting Help

- **Documentation**: [docs/](docs/)
- **Discussions**: [GitHub Discussions](https://github.com/OpusPopuli/opuspopuli/discussions)
- **Issues**: [GitHub Issues](https://github.com/OpusPopuli/opuspopuli/issues)

## License

Contributions are licensed under the [AGPL-3.0 License](LICENSE). Code contributions also need a signed Contributor License Agreement, which lets Opus Populi offer the platform under its [commercial license](LICENSE-COMMERCIAL.md) as well. See [Before You Open a Pull Request](#before-you-open-a-pull-request).

---

Thank you for contributing to Opus Populi and helping build better civic technology!
