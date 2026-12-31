// These suites stub the daemon's unrelated RPC responses. Supply its additive, synthetic
// identity response too. The actual before/after guard and response validation still run;
// workspace-peer-readers.test.tsx independently drives the real HTTP adapter and rebinding.
import {vi} from "vitest";
vi.mock("../src/ui/workspace-peer-source",()=>({generationForReply:()=>"a0000000-0000-4000-8000-000000000001",requestWorkspacePeer:async()=>({generation:"a0000000-0000-4000-8000-000000000001"})}));
