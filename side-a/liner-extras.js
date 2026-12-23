// Editorial supplements. Match the album AND its artist. The Seattle gig,
// for example, is context for the studio LP, never a credit for that session.
(() => {
  const key = v => String(v || "").normalize("NFKD").toLowerCase()
    .replace(/\s*\(\d+\)$/,"").replace(/^the\s+/,"").replace(/[^a-z0-9]/g,"");
  const entries = new Map();
  function add(artist, titles, scene, history, voices, sources) {
    const page={scene,history,voices,sources:sources.map(([title,url])=>({title,url}))};
    for (const title of titles) entries.set(key(artist)+"/"+key(title),page);
  }

  add("Marvin Gaye",["What’s Going On"],
    "Listen for the missing question mark. Obie Benson of the Four Tops had one in the title. By the time Marvin Gaye was finished, he wanted that title to read as a statement. The voices at the beginning make it sound as if you’ve walked into a conversation already underway.",
    "In 1969 Benson saw police beating young demonstrators while the Four Tops were in California. He took the experience to songwriter Al Cleveland. The other Tops thought the song too political. Even Joan Baez passed. Gaye took it on, rewrote parts of the melody and made the people in the song more vivid.",
    "Motown boss Berry Gordy worried about the cost to Gaye’s career. Jackson Browne heard an extraordinary protest against the war. Between those two judgments came a small act of disobedience. With Gordy away, Motown’s sales chief ordered 100,000 singles pressed. The Independent reports they sold out in four days.",
    [["The Independent • recollections of Benson, Gordy and Harry Balk","https://www.the-independent.com/arts-entertainment/music/features/marvin-gaye-whats-going-on-b1846502.html"],
     ["Performing Songwriter • the song’s origins","https://performingsongwriter.com/marvin-gaye-whats-going-on/"]]);

  add("Bruce Springsteen",["Born to Run"],
    "At the start of Thunder Road a man has a car and a proposition. By the end of Jungleland another pair have made it out of Jersey, and look what that got them. Play the two songs together. The second makes the promise in the first sound a little more reckless.",
    "American drivers had just lived through an oil embargo. In an interview at the Stone Pony, Springsteen remembered how precarious that everyday freedom could be. You could have the car and still be stuck at home if you couldn’t afford the fuel. He barely had a license himself.",
    "In 1975 Maureen Orth reported a curious split over the title track. The people Columbia consulted about a single thought it too long for Top 40. Manager Mike Appel gave a rough mix to stations that had already played Springsteen. Suddenly it was the stations asking for the record.",
    [["Newsweek • Maureen Orth’s 1975 cover story","https://maureenorth.com/1975/10/springsteen-arrives/"],
     ["TIME • Springsteen at the Stone Pony","https://time.com/7319963/bruce-springsteen-songs-albums-deliver-me-from-nowhere/"]]);

  add("John Coltrane",["A Love Supreme"],
    "There’s another way to hear the four musicians on this sleeve. Find the October 1965 performance at Seattle’s Penthouse. Pharoah Sanders brought another saxophone into the group and Donald Garrett added a second bass. Follow the low end of Acknowledgement and hear how much room a riff can leave for someone else.",
    "That performance survives because Seattle saxophonist Joe Brazil recorded it on reel-to-reel tape. Brazil later founded the Black Academy of Music. Students there could meet visiting musicians in free clinics. One of the people he brought in was McCoy Tyner, the pianist you’re hearing on this LP.",
    "Saxophonist Lonnie Williams, who started teaching and playing at the academy in 1973, remembered Brazil’s conviction that people deserved another chance. When a member of the community orchestra came home from Vietnam and asked for Joe Henderson, Brazil flew Henderson in.",
    [["KNKX • Joe Brazil and the Black Academy of Music","https://www.knkx.org/jazz/2026-03-02/reviving-joe-brazil-vision-jazz-community"],
     ["Impulse via uDiscover • Seattle personnel","https://www.udiscovermusic.com/news/impulse-john-coltrane-love-supreme-seattle/"]]);

  add("The Beach Boys",["Pet Sounds"],
    "Bruce Johnston remembered coming back from dinner in London and finding Keith Moon in the hotel lobby. Moon had news. John Lennon and Paul McCartney were upstairs in Johnston’s suite waiting to hear the new Beach Boys album. Johnston played the whole thing twice.",
    "The Beatles were working on Revolver. Johnston heard a family resemblance between the voices on Wouldn’t It Be Nice and Here, There and Everywhere. Beatles scholar Kenneth Womack is cautious about the timeline. Much of Revolver was already on tape. Try the two openings back to back and decide what you hear.",
    "McCartney himself was quite specific about the next Beatles LP. Looking back in 1990, he credited Pet Sounds with helping him find the direction for Sgt. Pepper. Al Jardine remembered a less reverent bit of advice from McCartney. The Beach Boys could stand to put more effort into the artwork.",
    [["People • Johnston and Jardine remember the sessions","https://people.com/the-beach-boys-celebrate-60-years-of-pet-sounds-album-memories-exclusive-11978084"],
     ["History • McCartney and the timeline of Revolver","https://www.history.com/articles/the-beatles-beach-boys-brian-wilson-paul-mccartney-rivalry"]]);

  add("Fleetwood Mac",["Rumours"],
    "Listen to the bass during Don’t Stop. The person keeping that cheerful song moving is John McVie. The upheaval that inspired Christine McVie to write it was the end of their marriage. For one pass through the chorus, imagine the audience is just the man on bass.",
    "By the time Bill Clinton adopted the song for his campaign, it had acquired a very different audience. He persuaded the band to reunite for his first inauguration. The song followed him to other candidates’ rallies for decades. In 2000 he even worked its refrain into the end of his convention speech.",
    "Christine told BBC Radio 2 that meeting up for the inauguration gave the musicians an excuse to play together again. To their surprise, they got along. In her telling, that small discovery helped set the stage for The Dance, the reunion record that followed years later.",
    [["The Guardian • John and Christine McVie","https://www.theguardian.com/music/2013/oct/28/john-mcvie-cancer-fleetwood-mac-tour"],
     ["Clinton Presidential Library • campaign music","https://www.clintonlibrary.gov/musicians-white-house"],
     ["BBC Radio 2 • 2004 interview transcript, fan archive","https://www.fleetwoodmac-uk.com/articles/2004/july/july2004-002.html"]]);

  add("The Beatles",["Abbey Road"],
    "On his 26th birthday George Harrison recorded a demo of Something. He’d already offered it to Jackie Lomax. Joe Cocker got a version on tape before the Beatles made theirs, but Abbey Road reached the shops first. Try Cocker’s recording after Harrison’s and listen to how differently they leave space at the end of a line.",
    "The single paired Something with Come Together. American charts initially counted the two sides separately. In the seventh week the totals came together and the record went to number one. That made Harrison the writer of a Beatles chart-topper, with a little help from the way a two-sided disc was counted.",
    "Harrison recalled that the opening phrase gave him his way into the chords. The players kept changing the colors underneath. Billy Preston joined on piano and Harrison sent his guitar through a rotating Leslie speaker. The string section that arrived in August had 12 violins, four violas, four cellos and one bass.",
    [["The Beatles • Harrison on Something and the session personnel","https://www.thebeatles.com/something-0"],
     ["The Beatles • George Harrison’s first A-side","https://www.thebeatles.com/today-would-have-been-georges-birthday-2"]]);

  add("Led Zeppelin",["Led Zeppelin IV","IV","Untitled","Led Zeppelin 4","ZoSo"],
    "Take the sleeve out and look at the man carrying the bundle. A clue to his identity turned up in a second album, a Victorian collection of photographs. Researcher Brian Edwards found the image there. A surviving piece of a signature and a handwriting match point to photographer Ernest Howard Farmer.",
    "The likely sitter was Lot Long, a thatcher who lived in Mere, Wiltshire. He was a widower by the time of the photograph. The identification remains a research finding with some uncertainty. A job, a village and a possible name make that load on his back feel rather different.",
    "Wiltshire Museum director David Dawson drew attention to the distance between Farmer’s life in London and the rural communities he photographed. Open the gatefold flat to see how Zeppelin played with the same contrast. Then try the jump from Rock and Roll to the mandolin on The Battle of Evermore.",
    [["UWE Bristol • how the photograph was identified","https://www.uwe.ac.uk/news/unidentified-figure-on-cover-of-iconic-album-revealed"],
     ["Wiltshire Museum • Victorian Wessex exhibition","https://www.wiltshiremuseum.org.uk/news-articles/exhibition/wiltshire-thatcher-a-photographic-journey-through-victorian-wessex/"],
     ["Robert Plant • Digging Deep on The Battle of Evermore","https://www.youtube.com/watch?v=Tb2YJIN193U"]]);

  window.egMoreHistory=(album,track="")=>entries.get(key(album?.artist)+"/"+key(album?.title)) || null;
})();
