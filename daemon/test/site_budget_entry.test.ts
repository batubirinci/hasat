import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHub } from "../src/hub";
import { openStore } from "../src/store";
import { deleteRecipe, listRecipes, saveRecipe, type Deps } from "../src/api";

it("the authenticated Masa roster can distinguish a new empty catalog from persisted budgets after the final recipe is deleted", () => {
  const home=mkdtempSync(join(tmpdir(),"h05-entry-"));
  const sql=join(home,"test.sqlite");
  let store=openStore(sql);
  const deps=():Deps=>({cfg:{home,port:0,token:"fixture-local",extensionDir:""},store,hub:createHub(),instance:async()=>{throw Error("Unexpected browser");}});
  const requested={include_site_budget:true};
  try{
    expect(listRecipes(deps(),{})).toEqual({recipes:[]}); // unchanged public default
    expect(listRecipes(deps(),requested)).toEqual({recipes:[],site_budget_active:false});
    saveRecipe(deps(),{id:"r1",name:"Example",mode:"json",browser:"headless",start:{urls:["http://localhost/synthetic"]}});
    store.traffic.configure("localhost",100);
    expect(listRecipes(deps(),requested)).toMatchObject({recipes:[{id:"r1"}],site_budget_active:true});
    expect(deleteRecipe(deps(),{id:"r1"})).toEqual({deleted:true});
    expect(listRecipes(deps(),requested)).toEqual({recipes:[],site_budget_active:true});
    store.close();store=openStore(sql);
    expect(listRecipes(deps(),requested)).toEqual({recipes:[],site_budget_active:true});
    store.traffic.retire("localhost");
    expect(listRecipes(deps(),requested)).toEqual({recipes:[],site_budget_active:false});
    expect(listRecipes(deps(),{})).toEqual({recipes:[]});
  }finally{store.close();rmSync(home,{recursive:true,force:true});}
});
