import { runJob, type AnalysisJob, type AnalysisReply } from './analysisClient';

self.onmessage = (ev: MessageEvent<AnalysisJob>) => {
  let reply: AnalysisReply;
  try {
    reply = { timeline: runJob(ev.data) };
  } catch (err) {
    reply = { error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(reply);
};
