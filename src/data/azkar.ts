export interface Dhikr {
  id: string;
  title: string;
  arabic: string;
  transliteration?: string;
  translation: string;
  /** How many times to repeat. Shown with a tap counter when greater than 1. */
  count?: number;
  /** Extra guidance shown under the meaning. */
  note?: string;
  /** Marks a practice that does not come from the Qur'an or an authentic hadith. */
  traditional?: string;
  reference: string;
  url?: string;
}

export interface AzkarSet {
  id: string;
  title: string;
  intro: string;
  items: Dhikr[];
}

export const azkarSets: AzkarSet[] = [
  {
    id: "after-salah",
    title: "After every prayer",
    intro: "Remembrance the Prophet ﷺ kept after the obligatory prayers, in the order often printed in masjids.",
    items: [
      {
        id: "after-salah-istighfar",
        title: "Seek forgiveness",
        arabic: "أَسْتَغْفِرُ اللَّهَ",
        transliteration: "Astaghfirullāh.",
        translation: "I seek the forgiveness of Allah.",
        count: 3,
        reference: "Sahih Muslim 591",
        url: "https://sunnah.com/muslim:591",
      },
      {
        id: "after-salah-antas-salam",
        title: "You are Peace",
        arabic: "اللَّهُمَّ أَنْتَ السَّلَامُ وَمِنْكَ السَّلَامُ، تَبَارَكْتَ يَا ذَا الْجَلَالِ وَالْإِكْرَامِ",
        transliteration: "Allāhumma anta s-salām wa minka s-salām, tabārakta yā dhal-jalāli wal-ikrām.",
        translation: "O Allah, You are Peace and from You comes peace. Blessed are You, O Owner of Majesty and Honour.",
        count: 1,
        reference: "Sahih Muslim 591",
        url: "https://sunnah.com/muslim:591",
      },
      {
        id: "after-salah-tahlil-la-mani",
        title: "None can withhold what You give",
        arabic:
          "لَا إِلَٰهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَىٰ كُلِّ شَيْءٍ قَدِيرٌ، اللَّهُمَّ لَا مَانِعَ لِمَا أَعْطَيْتَ، وَلَا مُعْطِيَ لِمَا مَنَعْتَ، وَلَا يَنْفَعُ ذَا الْجَدِّ مِنْكَ الْجَدُّ",
        transliteration:
          "Lā ilāha illa llāhu waḥdahu lā sharīka lah, lahu l-mulku wa lahu l-ḥamdu wa huwa ʿalā kulli shay’in qadīr. Allāhumma lā māniʿa limā aʿṭayta, wa lā muʿṭiya limā manaʿta, wa lā yanfaʿu dhal-jaddi minka l-jadd.",
        translation:
          "There is no god but Allah alone, without partner. His is the dominion and His is the praise, and He has power over all things. O Allah, none can withhold what You give, none can give what You withhold, and no one’s wealth or rank can avail them against You.",
        count: 1,
        reference: "Sahih al-Bukhari 844",
        url: "https://sunnah.com/bukhari:844",
      },
      {
        id: "after-salah-ayatul-kursi",
        title: "Ayatul Kursi",
        arabic:
          "ٱللَّهُ لَآ إِلَٰهَ إِلَّا هُوَ ٱلْحَىُّ ٱلْقَيُّومُ ۚ لَا تَأْخُذُهُۥ سِنَةٌ وَلَا نَوْمٌ ۚ لَّهُۥ مَا فِى ٱلسَّمَٰوَٰتِ وَمَا فِى ٱلْأَرْضِ ۗ مَن ذَا ٱلَّذِى يَشْفَعُ عِندَهُۥٓ إِلَّا بِإِذْنِهِۦ ۚ يَعْلَمُ مَا بَيْنَ أَيْدِيهِمْ وَمَا خَلْفَهُمْ ۖ وَلَا يُحِيطُونَ بِشَىْءٍ مِّنْ عِلْمِهِۦٓ إِلَّا بِمَا شَآءَ ۚ وَسِعَ كُرْسِيُّهُ ٱلسَّمَٰوَٰتِ وَٱلْأَرْضَ ۖ وَلَا يَـُٔودُهُۥ حِفْظُهُمَا ۚ وَهُوَ ٱلْعَلِىُّ ٱلْعَظِيمُ",
        translation:
          "Allah: there is no god but Him, the Ever-Living, the Sustainer of all. Neither drowsiness nor sleep overtakes Him. To Him belongs whatever is in the heavens and the earth. Who could intercede with Him except by His permission? He knows what is before them and what is behind them, and they grasp nothing of His knowledge except what He wills. His Kursi extends over the heavens and the earth, and preserving them does not tire Him. He is the Most High, the Most Great.",
        count: 1,
        note: "Whoever recites it after every obligatory prayer, nothing stands between them and Paradise except death (an-Nasa’i, as-Sunan al-Kubra 9928).",
        reference: "Qur’an · Al-Baqarah 2:255",
        url: "https://quran.com/2/255",
      },
      {
        id: "after-salah-help-me",
        title: "Help me remember You",
        arabic: "اللَّهُمَّ أَعِنِّي عَلَىٰ ذِكْرِكَ وَشُكْرِكَ وَحُسْنِ عِبَادَتِكَ",
        transliteration: "Allāhumma aʿinnī ʿalā dhikrika wa shukrika wa ḥusni ʿibādatik.",
        translation: "O Allah, help me to remember You, to thank You, and to worship You in the best way.",
        count: 1,
        note: "The Prophet ﷺ told Mu‘adh never to leave saying this at the end of every prayer.",
        reference: "Sunan Abi Dawud 1522",
        url: "https://sunnah.com/abudawud:1522",
      },
      {
        id: "after-salah-subhanallah",
        title: "SubhanAllah",
        arabic: "سُبْحَانَ اللَّهِ",
        transliteration: "Subḥāna llāh.",
        translation: "Glory be to Allah.",
        count: 33,
        reference: "Sahih Muslim 597",
        url: "https://sunnah.com/muslim:597",
      },
      {
        id: "after-salah-alhamdulillah",
        title: "Alhamdulillah",
        arabic: "الْحَمْدُ لِلَّهِ",
        transliteration: "Al-ḥamdu lillāh.",
        translation: "All praise is for Allah.",
        count: 33,
        reference: "Sahih Muslim 597",
        url: "https://sunnah.com/muslim:597",
      },
      {
        id: "after-salah-allahu-akbar",
        title: "Allahu Akbar",
        arabic: "اللَّهُ أَكْبَرُ",
        transliteration: "Allāhu akbar.",
        translation: "Allah is the Greatest.",
        count: 33,
        reference: "Sahih Muslim 597",
        url: "https://sunnah.com/muslim:597",
      },
      {
        id: "after-salah-complete-hundred",
        title: "Complete the hundred",
        arabic: "لَا إِلَٰهَ إِلَّا اللَّهُ وَحْدَهُ لَا شَرِيكَ لَهُ، لَهُ الْمُلْكُ وَلَهُ الْحَمْدُ وَهُوَ عَلَىٰ كُلِّ شَيْءٍ قَدِيرٌ",
        transliteration: "Lā ilāha illa llāhu waḥdahu lā sharīka lah, lahu l-mulku wa lahu l-ḥamdu wa huwa ʿalā kulli shay’in qadīr.",
        translation: "There is no god but Allah alone, without partner. His is the dominion and His is the praise, and He has power over all things.",
        count: 1,
        note: "Whoever completes the hundred with this has their sins forgiven, even if they are like the foam of the sea.",
        reference: "Sahih Muslim 597",
        url: "https://sunnah.com/muslim:597",
      },
    ],
  },
  {
    id: "names-of-allah",
    title: "Names of Allah",
    intro: "“Allah has ninety-nine names; whoever preserves them will enter Paradise” (Sahih al-Bukhari 7392). Call on Him by them: “To Allah belong the most beautiful names, so call upon Him by them” (Al-A‘raf 7:180).",
    items: [
      {
        id: "name-ar-rahman",
        title: "Ar-Rahman · The Most Compassionate",
        arabic: "يَا رَحْمَٰنُ",
        transliteration: "Yā Raḥmān.",
        translation: "The One whose mercy and blessings reach every being, without distinction.",
        count: 100,
        traditional: "A Names-of-Allah booklet suggests reciting it 100 times after each obligatory prayer for good memory, awareness, and a lighter heart.",
        reference: "Qur’an · Al-Fatihah 1:3",
        url: "https://quran.com/1/3",
      },
      {
        id: "name-ar-rahim",
        title: "Ar-Rahim · The Most Merciful",
        arabic: "يَا رَحِيمُ",
        transliteration: "Yā Raḥīm.",
        translation: "The One whose special mercy is for those who believe, above all in the Hereafter.",
        count: 100,
        traditional: "A Names-of-Allah booklet suggests reciting it 100 times after Fajr, so that people are kind to you and you are kept safe from worldly hardship.",
        reference: "Qur’an · Al-Ahzab 33:43",
        url: "https://quran.com/33/43",
      },
      {
        id: "name-al-khaliq",
        title: "Al-Khaliq · The Creator",
        arabic: "يَا خَالِقُ",
        transliteration: "Yā Khāliq.",
        translation: "The One who brings all things into being from nothing, knowing all that will happen to them.",
        count: 100,
        traditional: "A Names-of-Allah booklet suggests reciting it 100 times a day for seven days in a row.",
        reference: "Qur’an · Al-Hashr 59:24",
        url: "https://quran.com/59/24",
      },
    ],
  },
];
