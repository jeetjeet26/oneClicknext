import{it,expect}from'vitest'
import{accountAuthRedirect,localAuthRedirect}from'./redirect'

const id = "1f2d3c44-5211-4111-8211-111111111111";
it.each([
  `/dashboard/leads?queue=new&propertyId=${id}&fromPortfolio=1`,
  "/dashboard/lumaleasing?tab=conversations&filter=needs-reply",
  `/dashboard/properties/new?resume=${id}`,
  `/dashboard/portfolio?source=campaigns&propertyId=${id}&days=30`,
  `/dashboard/community?section=knowledge&knowledgeFile=${id}&knowledgeExtraction=${id}`,
  `/dashboard/community?section=knowledge&reviewMaterial=${id}&reviewVersion=${id}`,
  "/dashboard/community?sourceView=uses&reviewMaterial=all",
])("returns to the same task after an expired session on %s", (target) => {
  const login = localAuthRedirect(target + "&token=discard&redirect=discard");
  expect(accountAuthRedirect(login, true)).toBe(target);
});

it("keeps unrelated or unrecognized workflow parameters out of the sign-in URL", () => {
  expect(localAuthRedirect(`/dashboard/home?resume=${id}&queue=new&source=campaigns`)).toBe("/dashboard/home");
  expect(localAuthRedirect("/dashboard/properties/new?resume=invalid")).toBe("/dashboard/properties/new");
  expect(localAuthRedirect("/dashboard/leads?queue=all&filter=needs-reply")).toBe("/dashboard/leads");
  expect(localAuthRedirect("/dashboard/portfolio?source=https://example.test")).toBe("/dashboard/portfolio");
});

it('preserves exact invitation review for new and existing accounts',()=>{expect(accountAuthRedirect('/join/team',false)).toBe('/join/team');expect(accountAuthRedirect('/join/team',true)).toBe('/join/team');expect(accountAuthRedirect('/dashboard/team',false)).toBe('/onboarding')})
it.each(['//outside.invalid','/\\outside.invalid','https://outside.invalid','/\n/outside.invalid'])('rejects outside redirect %s',v=>expect(localAuthRedirect(v)).toBe('/dashboard/home'))

it('keeps private account security available without organization membership',()=>{expect(accountAuthRedirect('/account/security',false)).toBe('/account/security');expect(accountAuthRedirect('/account/security/other',false)).toBe('/onboarding')})
