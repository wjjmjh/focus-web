/**
 * Public sync API. The engine lives in ./sync/ split by responsibility:
 * types (protocol), outbox (atomic queue + middleware), dispatch (push),
 * remote (pull/apply/stream), status (user-visible state), validate
 * (wire-row checking), index (boot lifecycle).
 */
export * from "./sync/index";
