// The UI now validates a persisted version after each daemon result. Flush real IDB
// transaction turns (and React commits), not just HTTP Promise microtasks. This clock
// never advances simulated app polling or skips/asserts success of any product read.
import {act} from "react";
import {workspaceTx,reqResult,markerKey} from "../src/db";
export async function settleWorkspace(){
 for(let i=0;i<5;i++)await act(async()=>{await workspaceTx("readonly",async tx=>{await reqResult(tx.objectStore("rows").get(markerKey));});});
}
