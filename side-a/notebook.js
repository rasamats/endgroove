// Original listening prompts and short, sourced editorial notes. Match the
// recording, never infer issue or copy details from an album name.
(() => {
  const norm = s => String(s||'').toLowerCase().normalize('NFKD')
    .replace(/\s*[(\[].*?(?:edition|remaster|version|stereo|mono|anniversary).*?[)\]]/gi,'')
    .replace(/^the /,'').replace(/\s*\(\d+\)$/,'').replace(/[^\p{L}\p{N}]/gu,'');
  const notes = new Map();
  function record(band, name, artist, story, dates, refs, songs) {
    const timeline = dates.map(([date,event]) => ({date,event}));
    const sources = refs.map(([title,url]) => ({title,url}));
    const tracks = songs.trim().split('\n').map(row => {
      const [title,story,cue] = row.split('|'); return {title,story,cue};
    });
    const entry = {album:name.split('/')[0],band,artist,story,timeline,sources,tracks}; for(const album of name.split('/')) notes.set(norm(band)+'/'+norm(album), entry);
  }
  window.egLibraryNotes = album => notes.get(norm(album?.artist)+'/'+norm(album?.title)) || null;

  record('Miles Davis','Kind of Blue',
    'Davis used the two pianists almost like changes of light. Bill Evans leaves air between chords. Wynton Kelly makes one blues swing so hard you can tell which track is his without reading the jacket.',
    'Flip this record over and you jump seven weeks. The three pieces on the first side were cut in a day. The group returned to the same Manhattan studio for two long performances on the second. An entire alternate take of Flamenco Sketches survived. Compare the two and hear the same sequence of harmonic colors produce two different journeys.',
    [['2 Mar 1959','Columbia 30th Street, New York. So What, Freddie Freeloader and Blue in Green.'],['22 Apr 1959','The sextet returns for All Blues and Flamenco Sketches.']],
    [['Miles Davis • Legacy session log','https://milesdavis.com/albums/kind-of-blue-legacy-edition/'],['The April date • Miles Davis archive','https://milesdavis.com/news/60-years-ago-miles-davis-completes-kind-of-blue/']],
    `So What|The bass gets to ask the question. The horns take the shorter, answering part you might expect the bass to play.|Follow the two-note answer and notice when the whole exchange rises a half step.
Freddie Freeloader|Wynton Kelly takes the piano chair here. His little replies create another conversation behind the soloists.|Listen just behind the trumpet for the way the piano pushes the beat along.
Blue in Green|The circular form makes it wonderfully difficult to hear where a chorus begins. Each entrance changes the apparent temperature.|Wait for the first muted trumpet note to surface from the piano introduction.
All Blues|A swaying six-beat pattern keeps going beneath nearly everything, even when the soloists seem to float free of it.|Try counting two big beats and then six small ones under the same passage.
Flamenco Sketches|The soloists move through a series of scales at their own pace. A chord change can feel like somebody opening a curtain.|Compare how long each soloist lingers before the harmony turns darker.`);
  record('John Coltrane','A Love Supreme',
    'McCoy Tyner, Jimmy Garrison and Elvin Jones each get room to reset the quartet’s sense of time. Follow just one player through the suite and it becomes a different record.',
    'A single night in Rudy Van Gelder’s New Jersey studio gave us the quartet performances on the LP. The session reels also preserve vocal overdubs and alternate readings. The apparent inevitability of the chant at the end of the first movement was a choice you can hear Coltrane working out.',
    [['9 Dec 1964','Quartet session in Englewood Cliffs, New Jersey.'],['10 Dec 1964','A larger lineup revisits Acknowledgement. Compare the later archival release.']],
    [['John Coltrane • original lineup','https://store.johncoltrane.com/products/a-love-supreme-remastered-digipack-packaging-cd'],['The complete session reels','https://www.udiscovermusic.com/new-releases/a-love-supreme/']],
    `Acknowledgement|A four-note figure migrates from bass to saxophone to human voices. The music teaches you the words before anyone sings.|Hum along with the bass and hold that pitch when the tenor moves the shape around.
Resolution|Garrison’s unaccompanied entrance clears the room for a much more emphatic theme.|Hear how Tyner punctuates the spaces between the tenor phrases.
Pursuance|The drum opening acts almost like a count-in stretched into its own composition.|Follow the cymbal pulse through the piano solo and into the long bass passage.
Psalm|The saxophone takes on the pace and emphasis of a voice reciting a prayer.|If your jacket has the printed poem, follow it line by line against the tenor.`);
  record('Fleetwood Mac','Rumours',
    'Christine McVie, Stevie Nicks and Lindsey Buckingham each change the sound of the group when they take the lead. Mick Fleetwood and John McVie are the thread running through all three worlds.',
    'Engineer Ken Caillat remembers being asked to judge how everything sounded, then finding himself shaping the arrangements. When two instruments obscured each other, the team worked on giving each its own space. Try following the acoustic guitar through the loudest parts of Go Your Own Way. The illusion of a band playing all at once is built from dozens of such decisions.',
    [['1976','The band works on the album at the Record Plant in Sausalito and other studios.'],['1977','The eleven-song LP arrives. Later editions can place Silver Springs in the running order.']],
    [['Ken Caillat in Sound On Sound','https://www.soundonsound.com/techniques/classic-tracks-fleetwood-mac-go-your-own-way']],
    `Second Hand News|The arrangement turns a breakup into a surprisingly buoyant opening.|Listen for the percussive strum that nearly becomes a second drum kit.
Dreams|Repetition gives the vocal enormous freedom. Changes in the backing voices feel as big as chord changes.|Stay with the bass as the harmonies enter.
Never Going Back Again|A whole rhythm section seems to fit under one pair of hands.|Separate the regular low notes from the tumbling treble figure.
Don't Stop|The handoff between the singers helps the chorus sound like a group decision.|Follow the piano’s clipped accents into the chorus.
Go Your Own Way|The dislocated drum pattern makes the verse feel as if it is leaning forward against the guitar.|Ignore the vocal for a verse and find the downbeat from the bass.
Songbird|After the dense guitars, the space around the piano becomes part of the arrangement.|Listen to the sound that hangs in the room after each chord.
The Chain|A new bass figure turns the final stretch into a second song without breaking the tension.|Count how long the bass has the stage before the guitar comes in.
You Make Loving Fun|The keyboard supplies a springy inner rhythm underneath the lead.|Listen to the little spaces the keyboard leaves for the snare.
I Don't Want to Know|The voices move with such precision that their differences in tone stand out.|Pick just the lower harmony and see where it moves on its own.
Oh Daddy|The long vocal phrases make every small instrumental interjection count.|Listen for the keyboard answers in the gaps between lines.
Gold Dust Woman|The ending lets the arrangement fray until pitch and texture begin to blur.|Track the moment a backing voice starts to sound almost instrumental.
Silver Springs|On expanded editions this slow build offers a striking alternate destination for the record.|Compare the restrained first verse with the stacked voices at the end.`);
  record('Joni Mitchell','Blue',
    'Mitchell plays with the weight of a syllable much as a pianist plays with the weight of a chord. Her collaborators include James Taylor, Stephen Stills and drummer Russ Kunkel. Read the credits song by song to hear how often the ensemble changes.',
    'The early tapes offer a fascinating alternate route through Blue. Among the A&M recordings is a version of A Case of You with Taylor. On the finished album he also turns up on All I Want and California. Stills, meanwhile, is both the guitarist and bassist on Carey. Listen to the difference between those two kinds of company.',
    [['Summer 1970','A&M demo sessions in Hollywood.'],['Late 1970','More Blue sessions at A&M.'],['1971','Blue released.']],
    [['Joni Mitchell • original credits','https://jonimitchell.com/music/album.cfm?id=5&o=3'],['Joni Mitchell • session archive','https://jonimitchell.com/music/album.cfm?id=44']],
    `All I Want|Taylor’s guitar is part of the tightly wound string texture under a vocal that seems to keep inventing more space.|Can you hold the strumming rhythm while the melody stretches across it?
My Old Man|The piano gives the voice a place to land after its long arcs.|Listen for changes in touch when the lyric turns inward.
Little Green|The sleeve dates this composition several years earlier than the rest of the material.|Listen for how softly the repeated name ends each thought.
Carey|Stephen Stills plays bass and guitar. Kunkel is on drums.|Hear how the bass walks through the spaces in the strumming.
Blue|The title song makes a long vocal line feel almost weightless over the piano.|Follow the rests in the accompaniment.
California|Taylor and Kunkel are together again in a setting that moves like a travelogue.|Listen for the vocal jump as the destination comes into view.
This Flight Tonight|The change in vocal texture briefly puts a second scene inside the first.|Find the point where the sound seems to come through a radio.
River|A familiar winter tune slips into the piano introduction, already tinged with regret.|Notice how the opening figure sounds different when it comes back.
A Case of You|Taylor and Kunkel leave so much space that the smallest change in guitar attack comes through.|Listen to the movement underneath the longest held notes.
The Last Time I Saw Richard|The piano’s little digressions give the conversation an almost theatrical second voice.|Follow the right hand as the scene changes.`);

  record('The Beatles','Abbey Road',
    'Four writers have space here. Halfway through the closing sequence, try to pick out which singer has just taken over before the voice even arrives.',
    'An apparent farewell contains ideas the band had already played during filming in January. Twelve songs on the LP go back to those rehearsals. Later, George Martin and the band used the studio to turn some of their briefest fragments into one great stretch of music. Listen to how an ending composed of scraps can sound so deliberate.',
    [['January 1969','The filmed rehearsals include early runs at much of this material.'],['26 Sep 1969','Abbey Road released in Britain. Let It Be will follow it into stores.']],
    [['The Beatles • Abbey Road','https://www.thebeatles.com/abbey-road'],['The Beatles • The End','https://www.thebeatles.com/end']],
    `Come Together|The spaces between the bass phrases are almost as recognizable as the notes.|Follow the drums through the opening gaps.
Something|The bass keeps moving while the vocal holds still.|Listen for how the guitar figure leads the song back from the middle section.
Maxwell's Silver Hammer|The cheerfulness of the arrangement makes the story feel even stranger.|Count the metallic blows against the beat.
Oh! Darling|The vocal moves from pleading to a near shout without losing its sense of rhythm.|Track how far the lead leans behind the accompaniment.
Octopus's Garden|Ringo’s lead sits in a miniature underwater scene.|Listen behind the guitar break for submerged voices.
I Want You (She's So Heavy)|The repeating descent seems to collect more weight every time it comes around.|Wait for the exact way side one ends.
Here Comes the Sun|After the preceding side’s abrupt stop, the lightness of the guitar feels startling.|Try to tap a steady four through the middle passage.
Because|The chord changes seem to breathe as the voices move by tiny intervals.|Follow a middle harmony instead of the top line.
You Never Give Me Your Money|A whole little suite sits at the entrance to the bigger medley.|Count the changes of rhythmic feel before the final repeated figure.
Sun King|The segue makes it hard to say where one track gives way to the next.|Listen to the sounds between the guitars.
Mean Mr. Mustard|A character sketch becomes the hinge between two very different performances.|Notice the sister’s name and what follows immediately.
Polythene Pam|A sharp burst of acoustic strumming gives the sequence a jolt.|Keep counting through the transition into the next track.
She Came In Through the Bathroom Window|The lead changes hands over a continuous instrumental bridge.|Listen for the rolling drums just before the vocal.
Golden Slumbers|A piano ballad begins the last long arc of the medley.|Follow the swelling strings under the rising voice.
Carry That Weight|A melody from earlier in the medley comes back with a much bigger sound.|Compare the brass tune to the opening piano of You Never Give Me Your Money.
The End|A drum feature gives way to a conversation between guitars.|Count the short guitar turns and hear how the tone changes each time.
Her Majesty|The long pause makes this tiny acoustic portrait feel like a private afterthought.|Listen for the different ways it begins and ends.`);
  record('Pink Floyd','The Dark Side of the Moon',
    'Listen to the group as editors. Heartbeats, recorded speech and money sounds are placed as carefully as the sung lines. They tell a parallel story across both sides.',
    'Clare Torry’s voice was among the last layers recorded at Abbey Road. The studio recalls that she declined the first proposed Saturday because she had a ticket to see Chuck Berry. The band had spent months shaping the record. One late visitor gave its first side a climax without singing a single word.',
    [['30 May 1972','Work begins at Abbey Road, in Studios Two and Three.'],['9 Feb 1973','The studio’s documented recording period ends.']],
    [['Abbey Road • original studio paperwork','https://www.abbeyroad.com/news/the-dark-side-of-the-moon-studio-documents-3299']],
    `Speak to Me|The overture quietly tells you what the rest of the record will sound like.|How many of these sounds can you place by the end of side two?
Breathe (In the Air)|The sudden expansion from the opening collage gives the first chord enormous space.|Follow the highest sliding note.
On the Run|Repetition gives scattered noises a setting that feels like a real journey.|Hold on to the looping pattern through the moving effects.
Time|The alarm gives way to an unusually patient introduction.|Count how long it takes to reach a human voice.
The Great Gig in the Sky|Clare Torry’s wordless part has the arc of a full dramatic scene.|Notice how much of the later performance happens at low volume.
Money|Everyday objects establish the meter before a bass guitar spells it out.|Count seven pulses, then try the same count during the guitar solo.
Us and Them|The answering echoes create a conversation around a single singer.|Listen for the change in scale when the chorus arrives.
Any Colour You Like|Different electronic timbres seem to chase a version of themselves.|Follow the first sound across the stereo field.
Brain Damage|A small, almost domestic guitar figure makes the bursts of laughter feel uncomfortably close.|Listen to the voices behind the lead.
Eclipse|The last crescendo gives way to the small sound that started the whole record.|Stay with the fade until the pulse disappears.`);
  record('Led Zeppelin','Led Zeppelin IV/IV/Untitled/Led Zeppelin 4/ZoSo',
    'Try hearing this as a record about John Bonham’s range. His hard accents can turn a guitar riff around. His complete absence can make another song sound impossibly close.',
    'Jimmy Page wanted the musicians to live where they worked. A mobile studio outside Headley Grange let the band turn a Hampshire house into a set of recording rooms. Hear the distance behind the drums on the last cut, then try the intimate acoustic playing on the previous song. That contrast is the sound of the building becoming part of a record.',
    [['Nov 1970','Early sessions at Island Studios in London.'],['Jan 1971','The Rolling Stones Mobile Studio comes to Headley Grange.']],
    [['Led Zeppelin • Headley Grange','https://www.ledzeppelin.com/event/january-11-1971'],['Led Zeppelin • Island sessions','https://www.ledzeppelin.com/event/november-2-1970']],
    `Black Dog|The guitar and the unaccompanied voice seem to disagree about where the beat should land.|Tap through the silences as well as the riff.
Rock and Roll|The opening drum pattern can pull your ear onto the wrong beat.|Count backward from the first full-band accent.
The Battle of Evermore|Two voices turn a narrative into a dialogue.|Follow the higher voice and the mandolin together.
Stairway to Heaven|The arrangement makes scale itself a storytelling device.|Notice how late the first full drum entrance arrives.
Misty Mountain Hop|A keyboard part acts like a second rhythm guitar.|Listen for the vocal grouping against the repeated riff.
Four Sticks|A lopsided pattern becomes the steady center of this performance.|Try grouping the beats into different lengths.
Going to California|The empty spaces normally filled by drums leave every plucked note exposed.|Listen for the highest string answering the vocal.
When the Levee Breaks|Each hit carries a long trail of room sound behind it.|Follow the decay of the first snare stroke before the riff settles in.`);
  record('Marvin Gaye',"What's Going On",
    'Gaye uses the intimacy of a conversation to carry questions about war, poverty and the environment. Listen for how often a second Marvin seems to answer the first.',
    'That saxophone at the front of the record sounds like a musician drifting into a party. According to Apple Music’s album history, Eli Fontaine believed he was warming up. The gesture sets the terms for a whole LP where laughter, talk and orchestral writing belong to the same space.',
    [['21 May 1971','The album is released on Motown’s Tamla label.']],
    [['Apple Music • album history','https://100best.music.apple.com/vc/album/15'],['Motown • anniversary archive','https://www.marvingaye.net/motown-and-ume-celebrate-50th-anniversary-marvin-gayes-whats-going/']],
    `What's Going On|The voices around the opening saxophone make the listener a guest in the room.|Trace the bass line beneath the first vocal exchange.
What's Happening Brother|The point of view narrows from a public question to the uncertainties of one returning serviceman.|Follow the strings through the transition.
Flyin' High (In the Friendly Sky)|A very soft performance carries one of the record’s darkest stories.|Listen for the second vocal slipping away from the first.
Save the Children|Speaking and singing seem to become separate lines of thought.|Compare how the same phrase feels when spoken and sung.
God Is Love|The short form makes this sound like a turn in an ongoing conversation.|Listen to the percussion joining the next song.
Mercy Mercy Me (The Ecology)|A gently swaying groove frames a catalogue of environmental damage.|Wait for the sound of the final chords to change.
Right On|The extended groove opens a much wider stretch of time on side two.|Pick a percussion part and keep following it as the texture changes.
Wholy Holy|The layered voices make one singer sound like a gathering.|Listen for the lowest harmony.
Inner City Blues (Make Me Wanna Holler)|An economic argument comes down to the scale of a household budget.|Listen for the opening song coming back at the close.`);
  record('Bruce Springsteen','Born to Run',
    'Springsteen and Clarence Clemons share the cover. The songs explain why. When the singer runs out of words the saxophone can keep the story moving for minutes.',
    'After two albums that sold modestly, the pressure on this one was real. Springsteen spent roughly half a year on the title song alone. The result is so densely packed that a single instrument can disappear inside the mass. Turn the record over after Backstreets and see how quickly you can find the pulse underneath it all.',
    [['1974','Work on the title song at 914 Sound Studios.'],['25 Aug 1975','Columbia issues the LP.']],
    [['Bruce Springsteen • album archive','https://brucespringsteen.net/albums/born-to-run/'],['Recording chronology and references','https://en.wikipedia.org/wiki/Born_to_Run']],
    `Thunder Road|The invitation starts small enough for one person to hear and grows to fill the street.|Notice how long the piano carries the song before the band opens up.
Tenth Avenue Freeze-Out|The horn line acts like a character in the story of a band coming together.|Wait for the vocal introduction of the Big Man.
Night|The music is already moving at full tilt as the working day finally ends.|Hear how the short phrases keep accelerating the narrative.
Backstreets|A long piano introduction establishes a place before anyone names it.|Compare the first piano passage with the band’s return to that figure.
Born to Run|The sound seems almost too big for the speakers, yet a small repeating figure holds it together.|Follow the bright ringing notes tucked into the guitars.
She's the One|A repeating rhythm gives the singer room to pull against the pulse.|Clap the pattern under the longest vocal phrases.
Meeting Across the River|Sparse trumpet and bass turn a small-time deal into a scene you can almost see.|Listen for the space between the narrator and the trumpet.
Jungleland|The saxophone gets a long chapter of its own before the narrator returns.|Notice the first sound after the saxophone falls quiet.`);
  record('The Beach Boys','Pet Sounds',
    'Brian Wilson’s instrumental arrangements had their own complicated inner voices before the singers arrived. Bruce Johnston remembered hearing those tracks and assuming Mike Love had written words that often came from Tony Asher.',
    'The San Diego Zoo sleeve hides one of the voices on the album. Johnston recalled that his Columbia contract kept him off the front cover. A few days after the pictures were taken, the group was singing That’s Not Me. Look at the photograph, then listen for how difficult it is to count the people inside a single chord.',
    [['Feb 1966','Vocal sessions include an early version of I Know There’s an Answer.'],['16 May 1966','The album reaches record shops.']],
    [['Bruce Johnston • making the album','https://www.udiscovermusic.com/stories/exclusive-bruce-johnston-on-the-making-of-pet-sounds/'],['The Pet Sounds Sessions • archive','https://shop.udiscovermusic.com/collections/the-beach-boys-1/products/the-beach-boys-the-pet-sounds-sessions-highlights-2cd']],
    `Wouldn't It Be Nice|The opening seems to belong to a much smaller room than the first verse.|Catch the drum hit that opens the door.
You Still Believe in Me|An unusually delicate introduction returns in spirit at the end.|Follow the small high sounds through the final swell.
That's Not Me|A very individual declaration keeps acquiring supporting voices.|Listen for the lower part joining the lead.
Don't Talk (Put Your Head on My Shoulder)|The slow pulse seems almost physical.|Follow the bass as the strings begin to move.
I'm Waiting for the Day|Big percussion keeps interrupting moments of apparent calm.|Compare the first drum figure with the ending.
Let's Go Away for Awhile|An instrumental takes the place where another vocal set piece might have gone.|Choose the instrument you would treat as the lead singer.
Sloop John B|The voices gradually turn a solitary complaint into a group event.|Hear the individual lines cross as the arrangement fills.
God Only Knows|The ending turns a simple repeated phrase into an interlocking round.|Try to follow just one voice all the way out.
I Know There's an Answer|Its working identity on the session tapes was Hang On to Your Ego.|Listen for the low, buzzing color inside the break.
Here Today|The bass keeps moving independently of the vocal.|Listen deep into the instrumental break for room chatter.
I Just Wasn't Made for These Times|An uncanny high sound extends the sense of being out of place.|Hear where the backing voices echo the lead’s unease.
Pet Sounds|The title piece gives the instrumental colors a turn in the foreground.|Listen to the percussion like a set of sound effects.
Caroline, No|A song about loss dissolves into the sounds of the world outside.|Stay with the groove beyond the last sung note.`);
  const featured = new Set(notes.values());
  record('Kaveret','Sipurei Poogy/Sipurey Poogy/Poogy’s Tales/סיפורי פוגי',
    'Danny Sanderson brought together performers who could trade the lead, deliver a punchline and play rock guitar with equal conviction. Yoni Rechter on keyboards and Yitzhak Klepter on guitar would each go on to a career far beyond the group.',
    'Some of the earliest audiences expected folk music from a group whose name meant beehive. They got electric guitars and an elaborate running joke. The performers had built a little universe around Poogy, drummer Meir Fenigstein’s alter ego. Listen for the instant when a sketch turns into a song and the characters seem to join the band.',
    [['1973','The first album and performances for troops during the Yom Kippur War.'],['1974','Kaveret represents Israel at Eurovision in Brighton.']],
    [['Danny Sanderson • the Forward','https://forward.com/culture/178512/is-it-last-dance-for-kaveret-the-israeli-abba/'],['Hebrew track list • Beatnik','https://www.beatnik.co.il/product/kaveret-pugi/']],
    `סיפורי פוגי|The title introduces the character whose name traveled overseas with the group.|Listen for the boundary between storytelling and singing.
שיר המכולת|Sanderson’s account of the group includes the comic potential of a neighborhood grocery store.|Follow how the syllables land against the beat.
ביום ובלילה|The title pairs day and night.|Track how the singers divide each line.
שרות עצמי|A mundane idea, self-service, gets a place in the Poogy universe.|Listen for a setup and a musical punchline.
ילד מזדקן|Even the title contains a contradiction, a child growing old.|Try focusing on the harmony under the lead.
למרות הכל|Hearing this in the sequence brings out how abruptly Kaveret can change the mood.|Follow one instrumental voice between sung lines.
פה קבור הכלב|A Hebrew figure of speech becomes an invitation to hear the words literally.|Listen for how the repeated words acquire a new emphasis.
ספור הארון|The album keeps returning to storytelling as a form of music.|Track the rhythm of the delivery.
לא ידענו מה לעשות|A collective voice runs through the title, “we didn’t know what to do.”|Follow the handoffs between voices.
יוסי מה נשמע|The title addresses Yossi with an everyday greeting.|Does the first phrase sound more like speech or song?
המגפיים של ברוך|Baruch’s boots get the kind of attention most songs reserve for a lover.|Listen for the way the band accents the ends of phrases.
נחמד|A one-word title gives the delivery a lot of interpretive work.|Listen for a shift between sincerity and irony.
יו-יה|The finale makes the sound of the words as important as their meaning.|Try singing back the short refrain after the first pass.`);
  record('Sex Pistols',"Never Mind the Bollocks, Here's the Sex Pistols/Never Mind the Bollocks",
    'Sid Vicious was the public face of the bass slot by the time the album appeared. The band’s own account credits Steve Jones with most of the bass on the LP and Glen Matlock with Anarchy. It leaves a question mark over Bodies.',
    'A copy of this LP can tell you about the scramble to get it into shops. As French imports began to arrive, the British release moved forward. The band wanted Submission added, but thousands of LPs had already been pressed. Some buyers got the missing song as a separate seven-inch single. Check the sleeve, the disc and the running order before deciding a copy is incomplete.',
    [['Feb 1977','Sid Vicious replaces Glen Matlock.'],['7 Jun 1977','The band plays on the Thames during the Silver Jubilee.'],['28 Oct 1977','UK LP release. The North American edition follows in November with a different sequence.']],
    [['Sex Pistols • band archive and track order','https://www.sexpistolsofficial.com/records/never-mind-the-bollocks-heres-the-sex-pistols/'],['The Guardian • on the Thames','https://www.theguardian.com/music/2012/apr/29/sex-pistols-queen-jubilee-boat']],
    `Holidays in the Sun|The march at the front makes the entrance of the band feel like an event on a street.|Listen for when footsteps become a drumbeat.
Bodies|Even the official band history preserves uncertainty over whether Sid is audible here.|Try following the bass through the distorted guitar.
No Feelings|The title lands with almost comic regularity.|Listen to the short responses under the vocal.
Liar|The repeated accusation turns a word into a rhythm part.|Focus on Paul Cook’s accents behind it.
God Save the Queen|This was the second number played on the Jubilee boat, according to an eyewitness. Some North American copies put it a track later than the British LP.|Listen to how the final repeated phrase builds the kind of crowd participation a national anthem might invite.
Problems|This song trades places with God Save the Queen on some issues.|Compare the pulse at the opening and the extended ending.
Seventeen|The album’s generational argument gets compressed into a short blast.|Follow the pauses in the singing.
Anarchy in the UK|The band credits original bassist Glen Matlock on this cut.|Follow the bass and compare it with the next song.
Submission|The late addition that made some British copies a two-disc package.|Compare its loping pace with the first side.
Pretty Vacant|The opening guitar pattern practically invites an audience to join in.|Count the repeats before the full group arrives.
New York|A city enters the record’s catalogue of targets.|Listen for the bite in the consonants.
EMI|The band closes by naming its former record company.|Listen to how a corporate name becomes a hook.`);
  record('The Jimi Hendrix Experience','Axis: Bold as Love',
    'Mitch Mitchell keeps answering Hendrix, while Noel Redding’s bass often gives the guitar freedom to drift. On the shortest songs it is worth listening once to each of the three musicians in turn.',
    'Chas Chandler booked two London studios on the same day to give the group room to work through the new arrangements. A surviving demo takes Up From the Skies at a brisk pace. Compare it to the easy motion of the finished performance. Even in the space of a short pop song, the trio was testing how much room each musician needed.',
    [['June 1967','The Experience appears at Monterey.'],['July 1967','The American dates with the Monkees begin.'],['Dec 1967','British release of Axis.'],['15 Jan 1968','Reprise issues the US edition.']],
    [['Hendrix archive • session history and original mix','https://www.jimihendrix.com/editorial/the-jimi-hendrix-experience-bold-as-love-the-axis-bold-as-love-sessions-box-set-coming-november-7/']],
    `EXP|The LP opens as if you tuned in halfway through a broadcast.|Follow the sound across the speakers.
Up From the Skies|An earlier demo moves at a quicker clip. The released take leaves room for a conversation.|Follow the brushing sound under the questions.
Spanish Castle Magic|The riff feels massive because of how decisively it stops.|Count the spaces where the guitar drops out.
Wait Until Tomorrow|A miniature story unfolds on top of a guitar part that keeps interrupting itself.|Follow the small accents on the upper strings.
Ain't No Telling|In well under two minutes the band packs in a succession of sharp changes.|Try counting the different guitar shapes before the first return.
Little Wing|Listen past the opening guitar and there is a second improviser in the drum chair.|Follow Mitchell’s fills against the ends of the vocal phrases.
If 6 Was 9|The song gradually loses the boundaries suggested by its beginning.|Listen for the place where the pulse becomes hardest to hold.
You Got Me Floatin'|Side two opens in motion, with sounds seeming to run in different directions.|Focus on the guitar before the vocal enters.
Castles Made of Sand|The guitar’s reversed shapes rise into notes instead of falling away from them.|Trace the swells around the spaces in the vocal.
She's So Fine|A different singing voice changes the balance of the trio.|Compare the vocal blend with the previous song.
One Rainy Wish|A floating opening makes the harder accents sound especially abrupt.|Try counting in groups of three before the mood turns.
Little Miss Lover|The muted guitar becomes a percussion instrument.|Separate its scratches from the snare.
Bold as Love|The ending transforms the sound of the whole band while the players keep moving together.|Listen to the drums as the sweeping effect takes hold.`);
  record('WITCH','Lazy Bones!!',
    'WITCH grew out of several Zambian bands. Frontman Jagari Chanda’s ear for British pop, American soul and heavier electric music helped turn a repertoire of covers into something recognizably local.',
    'The LP sequence makes an argument about the range of Zamrock. Start with the slow burn of Black Tears, then drop in near the end on the title song. The fuzz is easy to recognize. The change in the relationship between the singing and the groove is what rewards a second listen.',
    [['1964','Zambian independence precedes the rise of the local rock circuit.'],['1975','WITCH releases Lazy Bones!!']],
    [['Jagari Chanda • oral history','https://www.psychedelicbabymag.com/2012/10/witch-interview-with-emmanuel-jagari.html'],['MusicBrainz • Zambian LP','https://musicbrainz.org/release/c50fef7c-dfe7-44d0-b2d2-4d2876a87f7a'],['Band archive','https://w-i-t-c-h.bandcamp.com/album/lazy-bones']],
    `Black Tears|The opening leaves time to hear the shape of the guitar tone before the whole side unfolds.|Follow the space between the bass notes.
Motherless Child|A familiar blues subject enters the band’s electric vocabulary.|Pick out the voice that answers the lead.
Tooth Factory|The title suggests a machine. Listen for which part of the groove actually works like one.|Try clapping just the repeated accents.
Strange Dream|The title makes a useful prompt for hearing changes in guitar texture.|Follow the longest sustained sound.
Look Out|A warning makes a sharp way to close a side.|Compare the vocal attack with the opening cut.
Havoc|The name echoes the group’s playful expansion of WITCH, We Intend to Cause Havoc.|Listen for how the rhythm section establishes the new side.
October Night|A song framed by time and place sits midway through the second side.|Follow the guitar behind the vocal.
Off Ma Boots|A compact cut makes an interesting contrast with the more spacious opening of the LP.|Listen for how quickly the main figure returns.
Lazy Bones|The title song slips a swinging pulse under the complaint of having to get up.|Find the bass movement that makes it bounce.
Little Clown|The closer offers one last angle on the group before the runout.|Compare the final guitar sound with the first one on Black Tears.`);
  record('Pink Floyd','The Piper at the Gates of Dawn',
    'Syd Barrett, Roger Waters, Richard Wright and Nick Mason made this record before David Gilmour joined. Barrett’s knack for tiny stories sits right next to the group’s appetite for stretching out on stage.',
    'The album had a working name, Projection, that could have been lifted from a club night. Its final title came from a chapter of The Wind in the Willows. Both fit. The band was finding room for long instrumental excursions and miniature story songs that would rarely have found their way into the same live set.',
    [['Feb–Jul 1967','Recording with producer Norman Smith.'],['Aug 1967','The British LP appears.']],
    [['Pink Floyd • UK sequence and recording notes','https://www.pinkfloyd.com/albums/the-piper-at-the-gates-of-dawn/']],
    `Astronomy Domine|Voices and electronic sounds put the listener at the controls of a strange machine.|Follow the descending riff through the chatter.
Lucifer Sam|A cat gets a guitar theme worthy of a spy film.|Notice how the low riff answers the voice.
Matilda Mother|The story seems to hover between the reader and the child hearing it.|Listen for the change in vocal color.
Flaming|A small tune is surrounded by a remarkably busy world of sound.|Count the textures behind the first verse.
Pow R. Toc H|The voices are as much a part of the percussion as the tune.|Try to hear where a mouth sound becomes an instrumental one.
Take Up Thy Stethoscope and Walk|An impatient vocal opens into a much looser band performance.|Follow the organ as the song opens up.
Interstellar Overdrive|A riff becomes a point of departure for the kind of exploration audiences heard in clubs.|Remember the opening figure and wait for it to reappear.
The Gnome|The scale suddenly shrinks from outer space to a single character.|Listen for the small accents that give the character a gait.
Chapter 24|The measured vocal makes the changes underneath it sound especially vivid.|Follow the held keyboard sounds.
Scarecrow|A ticking rhythm gives the picture an unusual stillness.|Listen for the strings underneath the last phrases.
Bike|The album ends by inviting you into a room full of sounds.|Pay attention to what is still moving once the singing stops.`);

  notes.set("כוורת/סיפוריפוגי", notes.get("kaveret/sipureipoogy"));
  notes.set("jimihendrix/axisboldaslove", notes.get("jimihendrixexperience/axisboldaslove"));
  window.egLibraryAlbums = () => Array.from(featured, n => ({title:n.album,artist:n.band, tracks:n.tracks.map(({title})=>({title}))}));
})();
