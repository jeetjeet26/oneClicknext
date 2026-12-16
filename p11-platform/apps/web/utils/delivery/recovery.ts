import {deliveryInput, type DeliveryInput} from './contracts';

// Store only the month for an interrupted draft. Other edits may include
// client notes and must never be kept in browser storage.
export function draftForRequest(stored: string | null, requestId: string) {
  if (!stored?.startsWith(requestId + "/")) return null;
  const result = deliveryInput.safeParse({operation:"report_draft",month:stored.slice(requestId.length + 1)});
  return result.success && result.data.operation === "report_draft" ? result.data : null;
}

type Receipt = {id?: string; actorId?: string; propertyId?: string; state?: string; status?: string};
export function savedState(receipt: Receipt, expected: {requestId:string;actorId:string;propertyId:string}, requireActor = true) {
  if (receipt.propertyId !== expected.propertyId || receipt.id !== expected.requestId ||
      (requireActor && receipt.actorId !== expected.actorId)) {
    throw Error("The result doesn’t match this account, community or request. Refresh and try again.");
  }
  if (receipt.state === "not_recorded" && requireActor) return "missing";
  if (receipt.state !== "saved" && receipt.state !== "replayed")
    throw Error("The server could not verify this change. Check again before retrying.");
  return receipt.status === "cancelled" ? "closed" : "saved";
}
export function recoveryInput(action: "check" | "close" | "retry", draft: ReturnType<typeof draftForRequest>): DeliveryInput | null {
  if (action === "close") return {operation:"cancel_request"};
  if (action === "retry" && draft) return draft;
  return null;
}
