import type { Dua } from "./duas.ts";

export interface DuaProfile {
  id: string;
  title: string;
  arabic: string;
  description: string;
  categories: string[];
  duaIds: string[];
}

const profileCatalog: DuaProfile[] = [
  { id: "students", title: "Students", arabic: "الطُّلَّاب", description: "For studying, exams, and the search for useful knowledge.", categories: ["Knowledge", "Guidance"], duaIds: ["knowledge", "hadith-benefit-from-knowledge", "quran-20-25-28", "quran-3-173", "hadith-rizq-knowledge-deeds", "hadith-muslim-2722", "hadith-bukhari-6369"] },
  { id: "parents", title: "Parents", arabic: "الآبَاءُ وَالأُمَّهَات", description: "For raising children with patience and asking for their protection.", categories: ["Family", "Protection"], duaIds: [
    "hadith-perfect-words-evil-eye", "hadith-ruqyah-evil-eye-envy", "quran-25-74", "quran-14-37", "quran-46-15", "quran-14-40-41", "quran-3-38",
  ] },
  { id: "career", title: "Career & Job Seekers", arabic: "العَمَلُ وَالرِّزْق", description: "For finding work, seeking provision, and making career decisions.", categories: ["Provision", "Guidance"], duaIds: ["hadith-rizq-knowledge-deeds", "quran-3-173", "quran-20-25-28"] },
  { id: "marriage-family", title: "Marriage & Family", arabic: "الزَّوَاجُ وَالأُسْرَة", description: "For marriage, relationships, and a peaceful home.", categories: ["Family", "Wellbeing"], duaIds: [
    "hadith-perfect-words-evil-eye", "quran-27-15", "quran-25-74", "quran-46-15", "quran-40-8",
  ] },
  { id: "new-muslims", title: "New Muslims", arabic: "المُسْلِمُونَ الجُدُد", description: "For learning the faith and asking for steadfastness.", categories: ["Guidance", "Worship"], duaIds: ["hadith-bukhari-6306", "hadith-greatest-name", "hadith-muslim-2721a", "quran-27-15"] },
  { id: "duas-for-parents", title: "Du’as for Parents", arabic: "الدُّعَاءُ لِلْوَالِدَيْن", description: "Ask for mercy and forgiveness for your parents, and give thanks for the blessings Allah gave them.", categories: ["Family", "Forgiveness"], duaIds: [
    "quran-17-24", "quran-14-40-41", "quran-71-28", "quran-27-19", "quran-40-8",
  ] },
  { id: "hardship-healing", title: "Hardship & Healing", arabic: "الشِّدَّةُ وَالشِّفَاء", description: "For difficult days, illness, and moments when you need comfort.", categories: ["Hardship", "Wellbeing"], duaIds: ["hadith-bukhari-6369", "quran-3-173", "hadith-ruqyah-evil-eye-envy", "hadith-laylatul-qadr-afw"] },
  { id: "daily-essentials", title: "Daily Essentials", arabic: "أَذْكَارٌ يَوْمِيَّة", description: "For everyday supplication and remembrance.", categories: ["Worship", "Everyday blessings"], duaIds: ["hadith-bukhari-6306", "hadith-muslim-2720", "hadith-rizq-knowledge-deeds", "hadith-perfect-words-evil-eye", "quran-27-15", "hadith-greatest-name", "hadith-laylatul-qadr-afw", "quran-2-285", "goodness"] },
];

const hiddenProfiles = new Set(["career", "hardship-healing"]);
export const duaProfiles = profileCatalog.filter(profile => !hiddenProfiles.has(profile.id));

export const findDuaProfile = (id: string) => duaProfiles.find(profile => profile.id === id);
export const duaProfileTitle = (id: string) => profileCatalog.find(profile => profile.id === id)?.title;

export function resolveProfileItems(id: string, library: readonly Dua[]): Dua[] {
  const profile = findDuaProfile(id);
  if (!profile) return [];
  return [...new Set(profile.duaIds)].flatMap(duaId => {
    const dua = library.find(item => item.id === duaId && !item.personal);
    return dua ? [dua] : [];
  });
}
