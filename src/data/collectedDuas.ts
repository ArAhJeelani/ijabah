import type { Dua } from "./duas.ts";

// Du'as transcribed from reference cards shared by the Ijabah team (Dec 2026).
// Arabic and references were checked against the hadith collections and Qur'an linked below.
// Keep each id unique and permanent: saved organizers refer to these ids.
export const collectedDuas: Dua[] = [
  {
    id: "hadith-laylatul-qadr-afw",
    title: "For Laylatul Qadr",
    arabic: "اللَّهُمَّ إِنَّكَ عَفُوٌّ تُحِبُّ الْعَفْوَ فَاعْفُ عَنِّي",
    translation: "O Allah, You are the Pardoner and You love to pardon, so pardon me.",
    translationAttribution: "Ijabah · English rendering",
    transliteration: "Allāhumma innaka ʿafuwwun tuḥibbu l-ʿafwa faʿfu ʿannī.",
    category: "Forgiveness",
    categories: ["Forgiveness", "Ramadan"],
    reference: "Jami‘ at-Tirmidhi 3513 · Sunan Ibn Majah 3850",
    url: "https://sunnah.com/tirmidhi:3513",
    context:
      "‘A’ishah asked the Prophet ﷺ what she should say if she knew which night was Laylatul Qadr, and he taught her these words.",
  },
  {
    id: "hadith-sayyidul-istighfar",
    title: "Sayyidul Istighfar · the best way to seek forgiveness",
    arabic:
      "اللَّهُمَّ أَنْتَ رَبِّي لَا إِلَٰهَ إِلَّا أَنْتَ، خَلَقْتَنِي وَأَنَا عَبْدُكَ، وَأَنَا عَلَىٰ عَهْدِكَ وَوَعْدِكَ مَا اسْتَطَعْتُ، أَعُوذُ بِكَ مِنْ شَرِّ مَا صَنَعْتُ، أَبُوءُ لَكَ بِنِعْمَتِكَ عَلَيَّ، وَأَبُوءُ لَكَ بِذَنْبِي، فَاغْفِرْ لِي، فَإِنَّهُ لَا يَغْفِرُ الذُّنُوبَ إِلَّا أَنْتَ",
    translation:
      "O Allah, You are my Lord; there is no god but You. You created me and I am Your servant. I hold to Your covenant and Your promise as much as I am able. I seek refuge in You from the evil of what I have done. I acknowledge Your favour upon me, and I acknowledge my sin, so forgive me, for none forgives sins except You.",
    translationAttribution: "Ijabah · English rendering",
    transliteration:
      "Allāhumma anta rabbī lā ilāha illā anta, khalaqtanī wa ana ʿabduka, wa ana ʿalā ʿahdika wa waʿdika mā istaṭaʿtu, aʿūdhu bika min sharri mā ṣanaʿtu, abū’u laka bi-niʿmatika ʿalayya, wa abū’u laka bi-dhanbī, faghfir lī, fa-innahu lā yaghfiru dh-dhunūba illā anta.",
    category: "Forgiveness",
    reference: "Sahih al-Bukhari 6306",
    url: "https://sunnah.com/bukhari:6306",
    context:
      "The Prophet ﷺ called this the master of seeking forgiveness: whoever says it with certainty in the day and dies before evening, or at night and dies before morning, is among the people of Paradise.",
  },
  {
    id: "hadith-greatest-name",
    title: "Calling Allah by His Greatest Name",
    arabic:
      "اللَّهُمَّ إِنِّي أَسْأَلُكَ أَنِّي أَشْهَدُ أَنَّكَ أَنْتَ اللَّهُ لَا إِلَٰهَ إِلَّا أَنْتَ الْأَحَدُ الصَّمَدُ الَّذِي لَمْ يَلِدْ وَلَمْ يُولَدْ وَلَمْ يَكُنْ لَهُ كُفُوًا أَحَدٌ",
    translation:
      "O Allah, I ask You, bearing witness that You are Allah; there is no god but You, the One, the Self-Sufficient, who neither begets nor was begotten, and to whom no one is equal.",
    translationAttribution: "Ijabah · English rendering",
    transliteration:
      "Allāhumma innī as’aluka annī ashhadu annaka anta llāhu lā ilāha illā anta l-aḥadu ṣ-ṣamadu lladhī lam yalid wa lam yūlad wa lam yakun lahu kufuwan aḥad.",
    category: "Worship",
    reference: "Sunan Abi Dawud 1493",
    url: "https://sunnah.com/abudawud:1493",
    context:
      "Buraydah narrated that the Prophet ﷺ heard a man pray this way and said he had called on Allah by His Greatest Name: when asked by it He gives, and when called by it He answers.",
  },
  {
    id: "hadith-rizq-knowledge-deeds",
    title: "For beneficial knowledge and good provision",
    arabic: "اللَّهُمَّ إِنِّي أَسْأَلُكَ عِلْمًا نَافِعًا، وَرِزْقًا طَيِّبًا، وَعَمَلًا مُتَقَبَّلًا",
    translation: "O Allah, I ask You for beneficial knowledge, good and pure provision, and deeds that are accepted.",
    translationAttribution: "Ijabah · English rendering",
    transliteration: "Allāhumma innī as’aluka ʿilman nāfiʿan, wa rizqan ṭayyiban, wa ʿamalan mutaqabbalan.",
    category: "Provision",
    categories: ["Provision", "Knowledge"],
    reference: "Sunan Ibn Majah 925",
    url: "https://sunnah.com/ibnmajah:925",
    context: "Umm Salamah reported that the Prophet ﷺ would say this after the salam of the Fajr prayer.",
  },
  {
    id: "hadith-ruqyah-evil-eye-envy",
    title: "Protection from the evil eye and envy",
    arabic:
      "بِسْمِ اللَّهِ أَرْقِيكَ، مِنْ كُلِّ شَيْءٍ يُؤْذِيكَ، مِنْ شَرِّ كُلِّ نَفْسٍ أَوْ عَيْنِ حَاسِدٍ، اللَّهُ يَشْفِيكَ، بِسْمِ اللَّهِ أَرْقِيكَ",
    translation:
      "In the name of Allah I recite over you, from everything that harms you, from the evil of every soul or envious eye. May Allah heal you. In the name of Allah I recite over you.",
    translationAttribution: "Ijabah · English rendering",
    transliteration:
      "Bismillāhi arqīka, min kulli shay’in yu’dhīka, min sharri kulli nafsin aw ʿayni ḥāsid, Allāhu yashfīka, bismillāhi arqīka.",
    category: "Protection",
    categories: ["Protection", "Hardship"],
    reference: "Sahih Muslim 2186 · also Sunan Ibn Majah 3523",
    url: "https://sunnah.com/muslim:2186",
    context:
      "Jibril recited this over the Prophet ﷺ when he was unwell. It is said over someone else, such as a child or a sick loved one.",
  },
  {
    id: "hadith-perfect-words-evil-eye",
    title: "Refuge in Allah’s perfect words from the evil eye",
    arabic: "أَعُوذُ بِكَلِمَاتِ اللَّهِ التَّامَّةِ، مِنْ كُلِّ شَيْطَانٍ وَهَامَّةٍ، وَمِنْ كُلِّ عَيْنٍ لَامَّةٍ",
    translation: "I seek refuge in the perfect words of Allah from every devil and every harmful creature, and from every evil eye.",
    translationAttribution: "Ijabah · English rendering",
    transliteration: "Aʿūdhu bi-kalimāti llāhi t-tāmmah, min kulli shayṭānin wa hāmmah, wa min kulli ʿaynin lāmmah.",
    category: "Protection",
    reference: "Sahih al-Bukhari 3371 · also Sunan Ibn Majah 3525",
    url: "https://sunnah.com/bukhari:3371",
    context:
      "The Prophet ﷺ sought refuge for al-Hasan and al-Husayn with these words, saying Ibrahim did the same for Isma‘il and Ishaq. For your children, say “U‘īdhukum” (I seek refuge for you).",
  },
  {
    id: "hadith-benefit-from-knowledge",
    title: "Benefit me through what I learn",
    arabic: "اللَّهُمَّ انْفَعْنِي بِمَا عَلَّمْتَنِي، وَعَلِّمْنِي مَا يَنْفَعُنِي",
    translation: "O Allah, benefit me through what You have taught me, and teach me what will benefit me.",
    translationAttribution: "Ijabah · English rendering",
    transliteration: "Allāhumma nfaʿnī bimā ʿallamtanī, wa ʿallimnī mā yanfaʿunī.",
    category: "Knowledge",
    reference: "Sunan Ibn Majah 251 · Jami‘ at-Tirmidhi 3599",
    url: "https://sunnah.com/ibnmajah:251",
    context:
      "A du’a the Prophet ﷺ made for knowledge. In at-Tirmidhi’s narration he adds “wa zidnī ‘ilmā” (and increase me in knowledge). A good du’a before studying or class.",
  },
  {
    id: "quran-3-173",
    title: "Allah is sufficient for us",
    arabic: "حَسْبُنَا ٱللَّهُ وَنِعْمَ ٱلْوَكِيلُ",
    translation: "Allah is enough for us, and He is the best One to rely on.",
    translationAttribution: "Ijabah · English rendering",
    transliteration: "Ḥasbunā llāhu wa niʿma l-wakīl.",
    category: "Hardship",
    categories: ["Hardship", "Knowledge"],
    reference: "Qur’an · Ali ‘Imran 3:173 (supplication excerpt)",
    url: "https://quran.com/3/173",
    context:
      "The believers said this when told a great army had gathered against them. Ibn ‘Abbas reported that Ibrahim said it when thrown into the fire (Sahih al-Bukhari 4563). Say it before exams and anything that worries you.",
  },
  {
    id: "quran-27-15",
    title: "Gratitude for Allah’s favours",
    prophet: "Dawud and Sulayman",
    prophetGroup: "Sulayman",
    arabic: "ٱلْحَمْدُ لِلَّهِ ٱلَّذِى فَضَّلَنَا عَلَىٰ كَثِيرٍۢ مِّنْ عِبَادِهِ ٱلْمُؤْمِنِينَ",
    translation: "Praise be to Allah, who has favoured us over many of His believing servants.",
    translationAttribution: "Ijabah · English rendering",
    transliteration: "Al-ḥamdu lillāhi lladhī faḍḍalanā ʿalā kathīrin min ʿibādihi l-mu’minīn.",
    category: "Gratitude",
    reference: "Qur’an · An-Naml 27:15 (supplication excerpt)",
    url: "https://quran.com/27/15",
    context:
      "Dawud and Sulayman praise Allah after He gives them knowledge. Allah promises: “If you are grateful, I will surely increase you” (Ibrahim 14:7).",
  },
];
