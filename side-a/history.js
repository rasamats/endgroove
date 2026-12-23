// Album-level facts and scene-level history have different scopes. Don't
// attach a critic's grade to a compilation, a song of the same name, or a band.
(() => {
  const key=s=>String(s||"").toLowerCase().normalize("NFKD").replace(/\s*\(\d+\)$/,"").replace(/^the /,"").replace(/[^\p{L}\p{N}]/gu,"");
  const pair=a=>[key(a?.artist),key(a?.title)];
  const ids={
    "jonimitchell/blue":["A","get_album.php?id=1840"],
    "fleetwoodmac/rumours":["A","get_album.php?id=1265"],
    "sexpistols/nevermindthebollocksheresthesexpistols":["A","get_artist.php?name=sex+pistols"],
    "marvingaye/whatsgoingon":["B+","get_artist.php?id=894&name=Marvin+Gaye"],
    "brucespringsteen/borntorun":["A","get_gl.php?g=A"],
    "jimihendrixexperience/axisboldaslove":["3/5","get_album.php?id=15293","Robert Christgau · Blender",["https://www.robertchristgau.com/xg/cdrev/hendrix-ble.php"]]
  };
  ids["jimihendrix/axisboldaslove"]=ids["jimihendrixexperience/axisboldaslove"];
  window.egCritics=a=>{
    const row=ids[pair(a).join("/")];
    return row?[{critic:row[2]||"Robert Christgau · Consumer Guide",score:row[0],url:"https://www.robertchristgau.com/"+row[1],alsoAt:row[3]||[]}]:[];
  };
  function folio(scene,history,voices,refs) {
    return {scene,history,voices,sources:refs.map(([title,url])=>({title,url}))};
  }
  const london=folio(
    "At London’s UFO club in 1967, a psychedelic performance could have two sets of authors. While Soft Machine played, Mark Boyle and Joan Hills projected the reactions of liquids and other materials. The images moved at their own speed. People in the crowd decided which sound went with which shape.",
    "Club nights, experimental art and the underground press shared a remarkably small patch of London. The excitement of the people inside those rooms reads very differently in the mainstream papers.",
    "One critic writing in The Guardian on 24 June 1967 was distinctly unimpressed. He wondered what all those overloaded senses actually produced and compared the scene’s idea of love to a slobbering puppy.",
    [["The Guardian • 24 June 1967","https://www.theguardian.com/books/2004/sep/11/featuresreviews.guardianreview11"],["Mark Boyle and Joan Hills • The Guardian","https://www.theguardian.com/news/2005/jun/10/guardianobituaries.artsobituaries"]]);
  const kaveret=folio(
    "Kaveret earned the nickname “the Israeli Beatles.” One clue to their appeal is hidden in the other name on some sleeves, Poogy. It belonged to a comic character played by drummer Meir Fenigstein. The band joined elaborate guitar parts to sketches and Hebrew wordplay. Even the jokes could turn up again as songs.",
    "The 1973 Yom Kippur War interrupted their early run. Called up as reservists, the musicians played in uniform for soldiers between battles. Danny Sanderson later told the Forward how those absurd songs gave frightened audiences a few minutes away from the fighting. Soldiers took those memories home.",
    "In 1974 the group took I Gave Her My Life to Eurovision. Sanderson later explained that he’d slipped a hint about two states into what sounded like a love song. He suspected the joke, and possibly the sweaters, had distracted the audience from the politics.",
    [["Danny Sanderson • interview in the Forward","https://forward.com/culture/178512/is-it-last-dance-for-kaveret-the-israeli-abba/"],["Jewish News • the Beatles comparison","https://www.jewishnews.co.uk/israeli-beatles-to-perform-in-london-to-help-those-living-below-poverty-line/"]]);
  const uk=folio(
    "On 7 June 1977 the Sex Pistols played God Save the Queen on a boat on the Thames during Elizabeth II’s Silver Jubilee. It was a parody of a royal procession, complete with police craft closing in. Now listen to how close the big repeated ending comes to a crowd singing together.",
    "What could someone leaving school that summer reasonably expect? In June 1977, Great Britain had 142,709 unemployed school leavers on the register. A year earlier that June figure had been 118,188. Those are same-month snapshots of registered school leavers, a particularly exposed group. The government had just reported 1.29 million people registered out of work in May. This was the summer Britain was being asked to celebrate.",
    "Melody Maker’s Allan Jones recalled police circling near Parliament before the first song. In a later Guardian oral history he put God Save the Queen second in the set. Even the week’s verdict was divided. NME had the Pistols at number one while the official chart had Rod Stewart.",
    [["Hansard • school leavers, 26 July 1977","https://api.parliament.uk/historic-hansard/written-answers/1977/jul/26/school-leavers"],["Hansard • employment debate, 14 June 1977","https://api.parliament.uk/historic-hansard/commons/1977/jun/14/unemployed-persons"],["The Guardian • eyewitness accounts","https://www.theguardian.com/music/2012/apr/29/sex-pistols-queen-jubilee-boat"]]);
  const zam=folio(
    "Trace the railway through Zambia’s Copperbelt. Kitwe had the Black Souls and the Boy Friends. In Ndola there was Amanaz. Emmanuel “Jagari” Chanda of WITCH remembered a circuit of clubs, trade fairs and agricultural shows stretching down the line through Lusaka to Livingstone. That gave the new electric sound places to travel.",
    "After independence in 1964, a push for Zambian music on the radio made room for local bands to write and record. Players worked the fuzz and volume of imported rock into a musical world that also included funk and Zambian dance rhythms. The mid-1970s copper slump cut into the economy that supported those audiences. Later blackouts and curfews made a night-time touring circuit much harder to sustain.",
    "For Chanda, one route into psychedelic rock began with his brother’s record player. They disagreed about what to put on it. His brother liked Jim Reeves. Chanda went from British beat groups to Hendrix, Deep Purple and Black Sabbath. WITCH even recast a Grand Funk Railroad hit as a celebration of being a Zambian band.",
    [["Jagari Chanda • 2012 oral history","https://www.psychedelicbabymag.com/2012/10/witch-interview-with-emmanuel-jagari.html"],["Zambian rock and the copper economy • The Guardian","https://www.theguardian.com/music/2021/jul/05/witch-the-glory-and-tragedy-of-zambias-psych-rock-trailblazers"],["Chanda on his contemporaries • Now-Again","https://www.nowagainrecords.com/a-history-of-zamrock-rbma-radio/"]]);
  const axis=folio(
    "In July 1967, a few weeks after Monterey, the Jimi Hendrix Experience were opening for the Monkees in America. Most of the audience couldn’t yet buy a US copy of the trio’s first LP. It arrived in late August. By December, Britain already had the second album, Axis. Reprise held the US release until 15 January 1968.",
    "How much had changed since those dates with the Monkees? When Cleveland reporter Jane Scott caught up with the band in 1968, Axis was No. 3 on Billboard’s album chart. The first Cleveland show had sold out in an hour and 45 minutes. The second sold out too. Scott asked what they’d play. Hendrix admitted they didn’t know. Noel Redding explained that sometimes they decided onstage.",
    "Before Monterey, Paul McCartney had watched Hendrix open a London show with Sgt. Pepper just days after its release. He later counted it among his greatest career honors. A very different verdict came from Robert Christgau looking back on Axis. He questioned the staying power of several songs while singling out Mitch Mitchell’s drumming. Try Little Wing twice, once for the guitar and once for Mitchell.",
    [["The Experience • Monterey","https://www.jimihendrix.com/news/celebrating-50-years-the-jimi-hendrix-experience-live-at-monterey/"],["The Monkees tour • Hendrix archive","https://www.jimihendrix.com/fr/editorial/hey-hey-were-the-experience/"],["Session tapes & release history","https://www.jimihendrix.com/hu/editorial/the-jimi-hendrix-experience-bold-as-love-the-axis-bold-as-love-sessions-box-set-coming-november-7/"],["Reprise timeline","https://www.jimihendrix.com/encyclopedia-tag/reprise-records/"],["Jane Scott • 1968 interview","https://www.jimihendrix.com/encyclopedia/?cat=437&month=1968-3&per_page=5"],["McCartney • The Beatles Story","https://www.beatlesstory.com/blog/jimi-hendrix-the-sgt-pepper-experience/"],["Christgau • retrospective","https://www.robertchristgau.com/get_album.php?id=15293"]]);
  const examples=[
   {artist:"Kaveret",title:"Sipurei Poogy"},
   {artist:"Sex Pistols",title:"Never Mind the Bollocks, Here's the Sex Pistols",trackTitle:"God Save the Queen"},
   {artist:"The Jimi Hendrix Experience",title:"Axis: Bold as Love"},
   {artist:"WITCH",title:"Lazy Bones!!"},
   {artist:"Pink Floyd",title:"The Piper at the Gates of Dawn"}];
  window.egExamples=()=>examples.map(a=>({...a,tracks:(window.egLibraryNotes?.(a)?.tracks||[]).map(t=>({title:t.title}))}));
  window.egHistory=(a,track="")=>{
    const [artist,title]=pair(a);
    if(/^(kaveret|caveret|כוורת|kaveretpoogy|poogykaveret)$/.test(artist) || artist==="poogy"&&/poogy|pogy|פוגי/.test(title))return kaveret;
    if(artist==="sexpistols"&&/godsavethequeen|nevermindthebollocks/.test(title+key(track)))return uk;
    if(/^(jimihendrixexperience|jimihendrix)$/.test(artist)&&title==="axisboldaslove")return axis;
    if(/zamrock/i.test([a?.genre,a?.styles,a?.title].join(" ")) || /^(ngozi family|ngozifamily|amanaz|chrissyzebbytembo|paulngozi|rikkiililonga|musio tunya|musiotunya|weintendtocausehavoc)$/.test(artist) ||
      artist==="witch"&&/lazybones|introduction|inthepast|lukombo|zango|includingjanet|havoc|kuomboka/.test(title))return zam;
    if((artist==="pinkfloyd"&&/piperatthegatesofdawn|saucerfulofsecrets/.test(title))||(artist==="beatles"&&/sgtpepper|magicalmysterytour/.test(title))||artist==="softmachine"&&/softmachine|volumetwo/.test(title))return london;
    if(artist==="jonimitchell"&&title==="blue") return folio("","","On 29 June 1971, a British newspaper listener already heard a change of subject. The Guardian’s reviewer felt Mitchell was turning her powers of observation inward. Compare the very public streets in California with the private conversation that ends the album.",[["The Guardian • 29 June 1971 review","https://www.theguardian.com/music/from-the-archive-blog/2021/jun/21/joni-mitchell-blue-reviewed-archive-1971"]]);
    if(artist==="milesdavis"&&title==="kindofblue")return folio("In 1959, two very different answers to the question of freedom in jazz arrived months apart. Davis gave his players scales and space. Ornette Coleman’s The Shape of Jazz to Come put a quartet in motion without a piano defining every change. Play So What and Lonely Woman back to back, following the bass on both.","","",[["Library of Congress • Ornette Coleman","https://www.loc.gov/static/programs/national-recording-preservation-board/documents/ShapeOfJazzToCome.pdf"],["Library of Congress • Miles Davis","https://www.loc.gov/static/programs/national-recording-preservation-board/documents/KindOfBlue.pdf"]]);
    if(artist==="pinkfloyd"&&title==="darksideofthemoon")return folio(
      "The audience got to hear a work in progress. Pink Floyd was playing the piece live in January 1972, four months before the Abbey Road sessions began. By the time the LP was finished the band had spent a year changing it in front of people.",
      "Try side two as a sequence about the outside world pressing in on a person. The sound of a till becomes a beat. The next track divides people into opposing camps. By the end the words and the music seem to be happening inside one head.",
      "Speaking after an early performance in Brighton, Nick Mason described how the musicians drew up a list of pressures that could crowd out what mattered to them. Money, travel, organized belief and physical danger all made the list. The running order starts to sound like the minutes of that conversation.",
      [["Pink Floyd • the live development of the LP","https://www.pinkfloyd.com/albums/the-dark-side-of-the-moon/"],["Nick Mason • contemporary reporting reprinted by The Guardian","https://www.theguardian.com/music/2013/mar/06/pink-floyd-dark-side-of-the-moon"]]);
    return window.egMoreHistory?.(a,track) || null;
  };
})();
