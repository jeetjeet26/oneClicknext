import { agencyFetch, agencyUrl } from "./client";
import { planBoard, type PlanBoard } from "./plans";
import { planUrl } from "./plan-client";
import { PRODUCT_LABELS } from "@/utils/actions/catalog";
import { type AgencyProduct, boardSchema, historySchema, type Board, type ReviewRecord } from "./contracts";

type Loaded<T> = { value:T; error:null } | { value:null; error:string };
type History = {items:ReviewRecord[]; nextBefore:string|null};

export function agencyLoadMessage(error: unknown, section: string) {
  if (error && typeof error === "object" && "status" in error) {
    if (error.status === 403) return "Your account cannot open " + section + " for this community.";
    if (error.status === 401) return "Sign in again to load " + section + ".";
  }
  return "We couldn’t load " + section + ". Refresh to try again.";
}

// Load current findings and history independently. A slow or failed history
// request must not block access to verified findings, or vice versa.
export async function loadAgencySections(
  propertyId:string, showBoard:(result:Loaded<Board>)=>void, showHistory:(result:Loaded<History>)=>void,
  read: (url:string)=>Promise<unknown> = agencyFetch,
) {
  await Promise.all([
    read(agencyUrl(propertyId)).then(raw => {
      const board = boardSchema.parse(raw);
      if(board.propertyId !== propertyId || board.items.some(i => i.evidence.propertyId !== propertyId)) throw Error();
      showBoard({value:board,error:null});
    }).catch(error => showBoard({value:null,error:agencyLoadMessage(error,"current findings")})),
    read(agencyUrl(propertyId,{kind:"history"})).then(raw => {
      const history = historySchema.parse(raw);
      if(history.propertyId !== propertyId || history.items.some(i => i.property_id !== propertyId || (i.evidence && i.evidence.propertyId !== propertyId))) throw Error();
      showHistory({value:history,error:null});
    }).catch(error => showHistory({value:null,error:agencyLoadMessage(error,"saved review history")})),
  ]);
}

export async function loadAgencyPlan(
  propertyId:string, product:AgencyProduct, read:(url:string)=>Promise<unknown> = agencyFetch
): Promise<Loaded<PlanBoard>> {
  try {
    const value = planBoard.parse(await read(planUrl(propertyId,product)));
    if (value.propertyId !== propertyId || value.product !== product ||
        value.evidence?.propertyId !== propertyId || value.evidence.product !== product) throw Error();
    return {value,error:null};
  } catch(error) {
    return {value:null,error:agencyLoadMessage(error,PRODUCT_LABELS[product] + " follow-up plans")};
  }
}
