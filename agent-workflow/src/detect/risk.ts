import type { RiskRule } from "../config.js";

// Language-agnostic defaults. A profile or .agent-workflow.yaml replaces them when a repo knows better.
export const GENERIC_HIGH_RISK: RiskRule[] = [
  { pattern: "(^|/)(auth|authn|authz|permissions?|security|acl|rbac|oauth|sso|crypto)([/._-]|$)", reason: "authentication, authorization or security code" },
  { pattern: "(^|/)(migrations?|db/migrate|flyway|liquibase)(/|$)|\\.sql$", reason: "database schema or migration" },
  { pattern: "(^|/)(package\\.json|package-lock\\.json|yarn\\.lock|pnpm-lock\\.yaml|requirements[^/]*\\.txt|poetry\\.lock|go\\.(mod|sum)|Cargo\\.(toml|lock)|pom\\.xml|build\\.gradle(\\.kts)?|[^/]*\\.csproj)$", reason: "dependency manifest or lockfile" },
  { pattern: "(^|/)(\\.github/workflows|\\.gitlab-ci\\.yml|Jenkinsfile|Dockerfile|docker-compose[^/]*\\.ya?ml|\\.circleci|terraform|k8s|helm)(/|$|\\.)", reason: "CI, container or infrastructure configuration" },
  { pattern: "(^|/)(payments?|billing|invoices?)([/._-]|$)", reason: "payments or billing" },
  { pattern: "(^|/)(\\.env[^/]*|secrets?[^/]*)$", reason: "secrets or environment configuration" },
];

export const GENERIC_MEDIUM_RISK: RiskRule[] = [
  { pattern: "(^|/)(api|routes?|controllers?|endpoints?|graphql|openapi)([/._-]|$)", reason: "public API surface" },
  { pattern: "(^|/)(models?|entities|repositor(y|ies)|dao|schema)([/._-]|$)", reason: "data model or persistence" },
  { pattern: "(^|/)(sagas?|reducers?|store|state)([/._-]|$)", reason: "application state and side effects" },
  { pattern: "(^|/)(i18n|locales?|translations?)(/|$)", reason: "translations" },
];
