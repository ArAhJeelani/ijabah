import type { Dua } from "./duas.ts";

export const duaTopics = [
  { slug: "knowledge", name: "Knowledge", title: "Du’as for Studying, Exams and Knowledge", description: "Find Qur’anic and prophetic du’as for studying, exams, and beneficial knowledge, with Arabic, English meanings, and source references.", cues: ["school", "study", "studying", "studies", "exam", "exams", "test", "tests", "homework", "college", "university", "learning", "education", "knowledge", "memorise", "memorize", "grades"] },
  { slug: "hardship", name: "Hardship", title: "Du’as for Hardship and Ease", description: "Read source-linked du’as for difficult days, patience, worry, and asking Allah for ease.", cues: ["hardship", "hard time", "difficult time", "difficulty", "overwhelmed", "anxious", "anxiety", "worried", "worry", "stressed", "stress", "patience", "ease"] },
  { slug: "family", name: "Family", title: "Du’as for Parents, Children and Family", description: "Read source-linked prayers for your parents, children, spouse, and family.", cues: ["family", "parent", "parents", "mother", "mom", "father", "dad", "children", "offspring", "spouse", "husband", "wife", "marriage"] },
  { slug: "guidance", name: "Guidance", title: "Du’as for Guidance and Steadfastness", description: "Explore sourced du’as asking Allah for a clear direction, a steadfast heart, and the straight path.", cues: ["guidance", "direction", "straight path", "steadfast", "steadfastness", "decision", "decisions", "decide", "choice", "choose", "crossroads"] },
  { slug: "forgiveness", name: "Forgiveness", title: "Du’as for Forgiveness and Repentance", description: "Find du’as for seeking Allah’s forgiveness, repentance, pardon, and mercy, with direct references.", cues: ["forgiveness", "forgive", "repent", "repentance", "tawbah", "pardon", "sins"] },
  { slug: "protection", name: "Protection", title: "Du’as for Protection and Safety", description: "Read sourced du’as asking Allah for protection, refuge, and safety.", cues: ["protection", "protect", "safety", "safe", "refuge", "danger", "harm"] },
  { slug: "provision", name: "Provision", title: "Du’as for Rizq, Work and Provision", description: "Explore sourced du’as for provision, livelihood, and turning to Allah in times of need.", cues: ["provision", "rizq", "job", "career", "livelihood", "money", "find work"] },
  { slug: "gratitude", name: "Gratitude", title: "Du’as for Gratitude and Thankfulness", description: "Read sourced prayers for thanking Allah and recognizing the blessings in your life.", cues: ["gratitude", "grateful", "thankful", "thankfulness", "giving thanks"] },
  { slug: "daily-life", name: "Everyday blessings", title: "Du’as for Daily Life", description: "Explore prayers for goodness in this life and the Hereafter, with Arabic and English meanings.", cues: ["daily", "everyday", "everyday blessings"] },
] as const;

export type DuaTopic = (typeof duaTopics)[number];

export const duaTopicPath = (topic: DuaTopic) => `/discover/topics/${topic.slug}`;

export function topicDuas(library: readonly Dua[], topic: DuaTopic) {
  return library.filter(dua => (dua.categories ?? [dua.category]).includes(topic.name));
}

export const discoverMetadata = {
  title: "Du’a Library — Arabic, English & Transliteration",
  description: "Search Ijabah’s library of sourced Islamic du’as in Arabic with English meanings and transliteration. Find supplications for study, hardship, family, forgiveness, and more.",
};

export const propheticMetadata = {
  title: "Prophetic Du’as from the Qur’an",
  description: "Read and save supplications from the lives of the prophets in the Qur’an, with Arabic, English meanings, and source links.",
};

export function libraryMetadata(path: string) {
  if (path === "/discover") return discoverMetadata;
  if (path === "/discover/prophetic") return propheticMetadata;
  return duaTopics.find(topic => duaTopicPath(topic) === path);
}
