// Content for The Ummah Corner (/discover/ummah).
//
// Rules this file follows (checked by src/data/ummahCorner.test.ts):
//  * Du'as are referenced by ID from the existing library, never copied, so saving,
//    scheduling and reading use the same entries as everywhere else in Ijabah.
//  * Only Qur'anic supplications are listed as sourced du'as. The one composed du'a
//    ("community-ummah") is labelled as composed, never as Qur'an or hadith.
//  * Every "Understand" statement is a short quotation from an organization's own page,
//    shown with its source and the date the page was checked. No figures are restated
//    here, because they change quickly; readers are sent to the source instead.
//  * Organizations are listed for information only. Ijabah has no partnership with any
//    of them and receives nothing from them.
//  * Every link was opened and read on the checked date. Payment pages hosted on
//    third-party domains are not linked.

export const resourcesCheckedOn = "2026-12-03";

export type CommunityId = "palestine" | "sudan" | "congo";

export interface Quotation { text: string; organization: string; url: string }
export interface Resource {
  organization: string;
  description: string; // in the organization's own words, quoted
  learnUrl: string;
  giveUrl?: string; // only a donation link shown on the organization's own page
}

export interface Community {
  id: CommunityId;
  name: string;
  fullName: string;
  intention: string; // what to hold in mind while making du'a (Ijabah's words, not a du'a text)
  duaIds: string[]; // library IDs; all Qur'anic except the composed community du'a
  understand: Quotation[];
  resources: Resource[];
}

export const composedUmmahDuaId = "community-ummah";

export const communities: Community[] = [
  {
    id: "palestine",
    name: "Palestine",
    fullName: "Palestine",
    intention: "Hold the families of Gaza and the West Bank in your heart. Ask Allah to protect them, to heal the wounded, to comfort those who grieve, and to grant them safety, relief and justice.",
    duaIds: ["quran-10-85-86", "quran-7-89", "quran-2-286", "quran-59-10", composedUmmahDuaId],
    understand: [
      { text: "We provide medical and psychological assistance to people affected by the ongoing conflict in the West Bank and Gaza.", organization: "Médecins Sans Frontières (MSF)", url: "https://www.msf.org/palestine" },
      { text: "UNICEF and partners remain on the ground responding to massive needs of families.", organization: "UNICEF", url: "https://www.unicef.org/sop" },
      { text: "We have been present in Israel and the occupied territories since 1967 and have offices in Tel Aviv, Gaza, and across the West Bank, including East Jerusalem.", organization: "International Committee of the Red Cross (ICRC)", url: "https://www.icrc.org/en/where-we-work/middle-east/israel-and-occupied-territories" },
    ],
    resources: [
      { organization: "International Committee of the Red Cross (ICRC)", description: "Present in Israel and the occupied territories since 1967, with offices in Gaza and across the West Bank.", learnUrl: "https://www.icrc.org/en/where-we-work/middle-east/israel-and-occupied-territories", giveUrl: "https://www.icrc.org/en/donate/israelgaza" },
      { organization: "Médecins Sans Frontières (MSF)", description: "Medical and psychological assistance to people affected by the conflict in the West Bank and Gaza.", learnUrl: "https://www.msf.org/palestine", giveUrl: "https://www.msf.org/donate" },
      { organization: "UNICEF State of Palestine", description: "UNICEF and partners on the ground responding to the needs of children and families.", learnUrl: "https://www.unicef.org/sop" },
      { organization: "Palestine Red Crescent Society", description: "“An officially recognized independent Palestinian National Society.”", learnUrl: "https://www.palestinercs.org/en" },
    ],
  },
  {
    id: "sudan",
    name: "Sudan",
    fullName: "Sudan",
    intention: "Hold the people of Sudan in your heart, especially its children. Ask Allah to feed the hungry, shelter those far from home, protect them from harm, and bring the fighting to an end.",
    duaIds: ["quran-28-24", "quran-28-21", "quran-14-35", "quran-7-126", composedUmmahDuaId],
    understand: [
      { text: "Children are bearing the biggest brunt of the Sudan crisis.", organization: "UNICEF", url: "https://www.unicef.org/sudan" },
      { text: "The ICRC has been present in Sudan since 1978, helping people affected by conflict in Darfur, Blue Nile, South Kordofan and Eastern Sudan.", organization: "International Committee of the Red Cross (ICRC)", url: "https://www.icrc.org/en/where-we-work/africa/sudan" },
      { text: "Since April 2023, we've shifted our humanitarian efforts in Sudan to respond to people's emerging needs from the ongoing conflict.", organization: "Médecins Sans Frontières (MSF)", url: "https://www.msf.org/sudan" },
    ],
    resources: [
      { organization: "International Committee of the Red Cross (ICRC)", description: "Helping people affected by conflict in Darfur, Blue Nile, South Kordofan and Eastern Sudan.", learnUrl: "https://www.icrc.org/en/where-we-work/africa/sudan", giveUrl: "https://www.icrc.org/en/donate/sudan-crisis" },
      { organization: "UNICEF Sudan", description: "Delivering lifesaving services and supplies to vulnerable children and families.", learnUrl: "https://www.unicef.org/sudan" },
      { organization: "Médecins Sans Frontières (MSF)", description: "Medical humanitarian response to needs arising from the conflict.", learnUrl: "https://www.msf.org/sudan", giveUrl: "https://www.msf.org/donate" },
    ],
  },
  {
    id: "congo",
    name: "Congo",
    fullName: "Democratic Republic of the Congo",
    intention: "Hold the people of the Congo in your heart. Ask Allah to protect them from violence, to heal the sick, to give strength to those who care for them, and to grant a just and lasting peace.",
    duaIds: ["quran-14-35", "quran-18-10", "quran-21-83", "quran-23-118", composedUmmahDuaId],
    understand: [
      { text: "The ICRC has been working in the Democratic Republic of the Congo since 1978, providing protection and assistance to victims of the armed conflicts.", organization: "International Committee of the Red Cross (ICRC)", url: "https://www.icrc.org/en/where-we-work/africa/democratic-republic-congo" },
      { text: "We offer medical care, respond to infectious diseases, and provide water and sanitation services in Democratic Republic of Congo (DRC).", organization: "Médecins Sans Frontières (MSF)", url: "https://www.msf.org/democratic-republic-congo" },
      { text: "Help UNICEF reach children in the DRC and respond wherever needs are most critical.", organization: "UNICEF", url: "https://www.unicef.org/drcongo/en" },
    ],
    resources: [
      { organization: "International Committee of the Red Cross (ICRC)", description: "Protection and assistance for people affected by the armed conflicts.", learnUrl: "https://www.icrc.org/en/where-we-work/africa/democratic-republic-congo", giveUrl: "https://www.icrc.org/en/donate/congo-emergency" },
      { organization: "Médecins Sans Frontières (MSF)", description: "Medical care, infectious disease response, and water and sanitation services.", learnUrl: "https://www.msf.org/democratic-republic-congo", giveUrl: "https://www.msf.org/donate" },
      { organization: "UNICEF Democratic Republic of the Congo", description: "Working for children in the DRC since 1963.", learnUrl: "https://www.unicef.org/drcongo/en" },
    ],
  },
];

/** The collection created by "Gather these du’as" (found again by this name). */
export const ummahCollectionName = "The Ummah";

export function findCommunity(id: string | null): Community {
  return communities.find(community => community.id === id) ?? communities[0];
}

/** Qur'anic entries say so in their reference; anything else is described honestly. */
export function sourceLabel(reference: string) {
  if (reference.startsWith("Qur’an")) return "Qur’an";
  return "Composed supplication · not from the Qur’an or hadith";
}
