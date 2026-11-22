// Shapes returned by the controller admin API (controller/app.py).
// Copied from controller/web-fixtures/types.ts, plus fields the API also returns that the UI reads.

export type IncidentStatus =
  | "OPEN"
  | "AWAITING_APPROVAL"
  | "RECOVERING"
  | "VERIFYING"
  | "ESCALATED"
  | "RESOLVED";

export type JobStatus = "PENDING" | "CLAIMED" | "SUCCEEDED" | "FAILED" | "REJECTED" | "EXPIRED" | "LOST";

export interface ServiceState {
  active?: string;
  sub?: string | null;
  result?: string | null;
  exec_main_status?: string | null;
  main_pid?: number | null;
  n_restarts?: string | null;
  diagnostics?: string[];
}

export interface Probe {
  name: string;
  url: string;
  ok: boolean | null;
  text: string;
  latency: number | null;
}

export interface NodeView {
  name: string;
  ip: string | null;
  hostname: string | null;
  online: boolean;
  age: number | null;
  skew: number | null;
  version: string | null;
  metrics: Partial<Record<"cpu" | "mem" | "swap" | "disk" | "load1", number | null>>;
  services: Record<string, ServiceState>;
  probes: Probe[];
}

export interface Incident {
  id: number;
  node: string;
  type: string;
  target: string;
  severity: string | null;
  status: IncidentStatus;
  first_bad_at: string | null;
  detected_at: string;
  updated_at: string | null;
  action_started_at: string | null;
  verified_at: string | null;
  resolved_at: string | null;
  observation: string | null;
  diagnosis: string | null;
  action: string | null;
  attempts: number;
  approved_by: string | null;
  note: string | null;
  resolution: string | null;
  next_action_at?: string | null;
  verify_deadline?: string | null;
}

export interface Job {
  id: string;
  incident_id: number | null;
  node: string;
  action: string;
  target: string;
  attempt: number | null;
  initiated_by: string | null;
  status: JobStatus;
  created_at: string;
  claimed_at: string | null;
  completed_at: string | null;
  exit_code: number | null;
  output: string | null;
}

export interface AuditEntry {
  id: number;
  ts: string;
  actor: string;
  event: string;
  node: string | null;
  incident_id: number | null;
  details: string | null;
}

export interface Overview {
  now: string;
  online: number;
  nodes: NodeView[];
  active: Incident[];
  recent: Incident[];
  jobs: Job[];
  audit: AuditEntry[];
}

export interface IncidentDetail {
  incident: Incident;
  evidence: unknown;
  jobs: Job[];
  audit: AuditEntry[];
  can_approve: boolean;
}

export interface MetricPoint {
  ts: string;
  cpu: number | null;
  mem: number | null;
  disk: number | null;
  load1: number | null;
}
