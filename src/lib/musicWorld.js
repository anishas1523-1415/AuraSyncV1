// The languages AuraSynq knows, with the artists people pick most for each. Used by Languages &
// artists (onboarding) and the Search page. `id` matches the classifier's language keys
// (lib/ir/classify.js) and a category page (/category/<id>). `face` is the artist whose photo
// fronts the language's tile.
export const LANGUAGES = [
  {
    id: "tamil", name: "Tamil", native: "தமிழ்", face: "Anirudh Ravichander", tint: ["#7c3aed", "#db2777"],
    artists: ["Anirudh Ravichander", "A.R. Rahman", "Sid Sriram", "Yuvan Shankar Raja", "Sai Abhyankkar", "Harris Jayaraj",
      "Ilaiyaraaja", "G. V. Prakash", "Santhosh Narayanan", "D. Imman", "Hiphop Tamizha", "Sean Roldan", "Dhanush", "Shreya Ghoshal", "Vijay Antony"],
  },
  {
    id: "hindi", name: "Hindi", native: "हिन्दी", face: "Arijit Singh", tint: ["#9333ea", "#6366f1"],
    artists: ["Arijit Singh", "Shreya Ghoshal", "Pritam", "Atif Aslam", "Jubin Nautiyal", "Neha Kakkar", "Badshah",
      "Vishal-Shekhar", "Sonu Nigam", "KK", "Shankar-Ehsaan-Loy", "Sachin-Jigar", "Darshan Raval", "Armaan Malik", "Anuv Jain"],
  },
  {
    id: "telugu", name: "Telugu", native: "తెలుగు", face: "Devi Sri Prasad", tint: ["#059669", "#7c3aed"],
    artists: ["Devi Sri Prasad", "S. Thaman", "Sid Sriram", "M. M. Keeravani", "Anurag Kulkarni", "Mangli", "Mickey J. Meyer",
      "Ram Miriyala", "Kaala Bhairava", "Hesham Abdul Wahab", "Karthik", "Shreya Ghoshal", "Geetha Madhuri", "Chinmayi", "Rahul Sipligunj"],
  },
  {
    id: "malayalam", name: "Malayalam", native: "മലയാളം", face: "Sushin Shyam", tint: ["#0d9488", "#2563eb"],
    artists: ["Sushin Shyam", "Vineeth Sreenivasan", "K. S. Chithra", "K. J. Yesudas", "Hesham Abdul Wahab", "Shaan Rahman",
      "Gopi Sundar", "Vidyasagar", "Sithara Krishnakumar", "Haricharan", "Dabzee", "Jakes Bejoy", "Vedan", "Sid Sriram", "Shreya Ghoshal"],
  },
  {
    id: "kannada", name: "Kannada", native: "ಕನ್ನಡ", face: "Arjun Janya", tint: ["#ca8a04", "#dc2626"],
    artists: ["Arjun Janya", "Sanjith Hegde", "V. Harikrishna", "Vijay Prakash", "Ajaneesh Loknath", "Raghu Dixit",
      "Chandan Shetty", "Rajesh Krishnan", "Charan Raj", "Puneeth Rajkumar", "Shreya Ghoshal", "Sonu Nigam", "Anuradha Bhat", "Vasuki Vaibhav", "Ravi Basrur"],
  },
  {
    id: "punjabi", name: "Punjabi", native: "ਪੰਜਾਬੀ", face: "Diljit Dosanjh", tint: ["#ea580c", "#9333ea"],
    artists: ["Diljit Dosanjh", "Sidhu Moose Wala", "AP Dhillon", "Karan Aujla", "Shubh", "Guru Randhawa", "Gurdas Maan",
      "Jasmine Sandlas", "Ammy Virk", "B Praak", "Harrdy Sandhu", "Imran Khan", "Babbu Maan", "Jass Manak", "Arjan Dhillon"],
  },
  {
    id: "english", name: "English", native: "English", face: "Taylor Swift", tint: ["#db2777", "#4f46e5"],
    artists: ["Taylor Swift", "The Weeknd", "Ed Sheeran", "Dua Lipa", "Billie Eilish", "Coldplay", "Drake", "Bruno Mars",
      "Ariana Grande", "Imagine Dragons", "Post Malone", "Justin Bieber", "Sabrina Carpenter", "Olivia Rodrigo", "Arctic Monkeys"],
  },
];

export const languageById = (id) => LANGUAGES.find((l) => l.id === id) || null;

// Languages in the listener's order: chosen ones first, then the rest
export function orderedLanguages(chosen = []) {
  const first = chosen.map(languageById).filter(Boolean);
  return [...first, ...LANGUAGES.filter((l) => !chosen.includes(l.id))];
}
