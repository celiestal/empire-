import type { SamRawOpportunity } from "@/lib/sam/types";

/** Test fixture shaped like a SAM.gov v2 record. Not real government data. */
export function rawNotice(): SamRawOpportunity {
  return {
    noticeId: "abc123",
    title: "Janitorial Supplies - Paper Towels and Hand Soap",
    solicitationNumber: " W911S2-27-Q-0001 ",
    fullParentPathName: "DEPT OF DEFENSE.DEPT OF THE ARMY.AMC.ACC.MICC.W6QM MICC-FT DRUM",
    fullParentPathCode: "021.2100.AMC.ACC.MICC.W911S2",
    postedDate: "2026-12-10",
    type: "Combined Synopsis/Solicitation",
    baseType: "Combined Synopsis/Solicitation",
    typeOfSetAside: "SBA",
    typeOfSetAsideDescription: "Total Small Business Set-Aside (FAR 19.5)",
    responseDeadLine: "2027-01-15T14:00:00-05:00",
    naicsCode: "424130",
    classificationCode: "8540",
    active: "Yes",
    pointOfContact: [{ type: "primary", fullName: "Test Officer", email: "officer@example.mil", phone: "5555550100", title: "Contract Specialist" }],
    description: "https://api.sam.gov/prod/opportunities/v1/noticedesc?noticeid=abc123",
    placeOfPerformance: { city: { name: "Fort Drum" }, state: { code: "NY" }, zip: "13602" },
    uiLink: "https://sam.gov/opp/abc123/view",
    resourceLinks: [
      "https://sam.gov/api/prod/opps/v3/opportunities/resources/files/2/download",
      "https://sam.gov/api/prod/opps/v3/opportunities/resources/files/1/download",
    ],
  };
}
