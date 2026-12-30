/** Operational limits and timings. Every magic number of the platform lives here. */
export const LIMITS = {
  build: {
    timeoutMs: 10 * 60_000,
    maxContextBytes: 100 * 1024 * 1024,
    maxContextFiles: 10_000,
    maxLogLines: 5_000,
  },
  deploy: {
    defaultStartupTimeoutSec: 60,
    minStartupTimeoutSec: 5,
    maxStartupTimeoutSec: 300,
    probeIntervalMs: 1_000,
    probeTimeoutMs: 3_000,
    /** A bot is considered started after staying alive for this long. */
    workerGraceMs: 5_000,
    drainMs: 2_000,
    stopTimeoutSec: 10,
    leaseMs: 30_000,
    leaseRenewMs: 8_000,
  },
  recovery: {
    delaysSec: [2, 5, 15, 30, 60],
    jitterRatio: 0.2,
    maxAttempts: 5,
    windowMs: 10 * 60_000,
    /** Healthy time after which the failure counter is reset. */
    stableMs: 2 * 60_000,
    livenessFailures: 3,
    reconcileIntervalMs: 3_000,
    livenessIntervalMs: 10_000,
  },
  /** Queued work: publications have their own slots so they never hold back a stop. */
  jobs: {
    deploymentConcurrency: 4,
    concurrency: 8,
    attempts: 5,
    backoffMs: 1_000,
    /** An unfinished job is published again after this long, until it is too old. */
    republishAfterMs: 2 * 60_000,
    giveUpAfterMs: 24 * 3_600_000,
  },
  metrics: {
    sampleIntervalMs: 10_000,
    diskIntervalMs: 60_000,
    rawRetentionHours: 6,
    rollupSeconds: 300,
  },
  logs: {
    maxLineBytes: 8 * 1024,
    /** Lines kept from a candidate that is being discarded. */
    failureTailLines: 500,
    maxLinesPerSecond: 500,
    pageSize: 200,
    maxPageSize: 1_000,
    streamBatch: 500,
    streamPollMs: 2_000,
    heartbeatMs: 15_000,
    revalidateMs: 5_000,
    minRedactableLength: 4,
  },
  terminal: {
    tokenTtlMs: 30_000,
    recentAuthMs: 15 * 60_000,
    idleTimeoutMs: 10 * 60_000,
    maxSessionMs: 60 * 60_000,
    maxSessionsPerUser: 3,
    revalidateMs: 2_000,
  },
  container: {
    pidsLimit: 256,
    tmpfsMb: 64,
    logMaxSize: '10m',
    logMaxFiles: '3',
    minCpuMillis: 50,
    maxCpuMillis: 2_000,
    minMemoryMb: 32,
    maxMemoryMb: 4_096,
    nonRootUid: 10_001,
  },
  node: {
    capacityCpuMillis: 8_000,
    capacityMemoryMb: 12_288,
    /** Extra reservation allowed while a candidate replaces a running version. */
    candidateHeadroomCpuMillis: 2_000,
    candidateHeadroomMemoryMb: 4_096,
  },
  auth: {
    sessionDays: 7,
    invitationTtlHours: 72,
    resetTokenTtlMinutes: 30,
    rateLimitWindowSec: 60,
    rateLimitMax: 10,
    minPasswordLength: 10,
  },
  api: {
    maxBodyBytes: 1024 * 1024,
    webhookMaxBodyBytes: 5 * 1024 * 1024,
    maxEnvImportBytes: 64 * 1024,
    maxVariablesPerEnvironment: 200,
    maxVariableValueBytes: 32 * 1024,
    pageSize: 30,
  },
  retention: {
    /** Healthy releases kept per environment besides the active one. */
    previousReleases: 5,
    auditDays: 365,
    sweepIntervalMs: 5 * 60_000,
  },
} as const;
