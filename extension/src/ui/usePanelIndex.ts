import {useEffect,useState} from "react";
import {listTables,type TableMeta} from "../db";
import {onWorkspaceChange} from "../workspace-events";
/** Unknown/offline is never an authoritative empty list. A slower previous attempt cannot
 * replace the outcome of a newer attempt after commit, reconnect, or unmount. */
export function usePanelIndex(){
 const [tables,setTables]=useState<TableMeta[]|null>(null),[unavailable,setUnavailable]=useState(false);
 useEffect(()=>{
   let gen=0;
   const refresh=()=>{const n=++gen;setTables(null);setUnavailable(false);
     void listTables().then(data=>{if(n===gen)setTables(data);},()=>{if(n===gen){setTables(null);setUnavailable(true);}});
   };
   const off=onWorkspaceChange(refresh);refresh();return ()=>{gen++;off();};
 },[]);
 return {tables,unavailable};
}
