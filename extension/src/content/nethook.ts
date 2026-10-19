import { installNetHook } from "../core/nethook";

// Registered by sw/capture.ts in the MAIN world at document_start, for the capture tab's host and only while it captures.
installNetHook(window);
