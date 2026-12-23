// Public metadata only. No listener ID, collection, account token or audio.
const agent = "EndgrooveApp/1.0 (+https://endgroove.netlify.app)";
const wiki = "https://en.wikipedia.org/w/api.php?";
const clean = s => String(s || "").replace(/\s+/g, " ").trim();
const personName = name => clean(name).replace(/\*+$/, "").replace(/\s*\(\d+\)$/, "").trim();
const key = s => clean(s).toLowerCase().normalize("NFKD").replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}]/gu,"");
const list = a => Array.isArray(a) ? a : [];

async function request(url, headers={}) {
  try {
    const response = await fetch(url, {headers:{"User-Agent":agent,Accept:"application/json",...headers}, signal:AbortSignal.timeout(3200)});
    return response.ok ? await response.json() : null;
  } catch { return null; }
}

// Only assign explicitly scoped credits to tracks. Preserve uncertain ranges
// exactly as printed on the album, including ranges which span two sides.
function credits(rows, positions) {
  return list(rows).filter(p => p?.name).map(p => {
    const scope = clean(p.tracks);
    const here = new Set();
    for (const token of scope.toUpperCase().split(/\s*[,;]\s*/)) {
      if (positions.includes(token) && token) here.add(token);
      const pair = token.split(/\s+(?:TO|THROUGH|[-–])\s+|(?<=\d)[-–](?=[A-Z])/);
      const a = positions.indexOf(pair[0]), b = positions.indexOf(pair[1]);
      if (pair.length === 2 && a >= 0 && b > a)
        for (const pos of positions.slice(a,b+1)) if(pos) here.add(pos);
    }
    return {name:personName(p.name),role:clean(p.role)||"Artist",scope,positions:[...here],id:Number(p.id)||0};
  });
}

export function pressingData(rel) {
  if(!rel||typeof rel!=="object")return null;
  const rows = list(rel?.tracklist).filter(t=>t?.title && t.type_ !== "heading");
  const positions = rows.map(t=>clean(t.position).toUpperCase());
  const people = credits(rel?.extraartists, positions);
  const tracks = rows.map((t,i)=>({
    title:clean(t.title),side:positions[i],length:clean(t.duration),
    people:[...credits(t.artists,[]),...credits(t.extraartists,[]),
      ...people.filter(p=>positions[i] && p.positions.includes(positions[i]))],
    artist:list(t.artists).map(p=>personName(p?.name)).join(", ")
  }));
  const rooms = list(rel.companies).filter(c=>c&&/recorded at|mixed at|mastered at|engineered at/i.test(c.entity_type_name))
    .map(c=>({role:clean(c.entity_type_name),name:personName(c.name)}));
  return {tracks,people,rooms,artistId:Number(rel.artists?.[0]?.id)||0,label:clean(rel.labels?.[0]?.name),date:clean(rel.released_formatted||rel.released||rel.year),
    releaseUrl:rel.id>0?"https://www.discogs.com/release/"+Number(rel.id):""};
}

async function artistProfile(id,artist) {
  if(!id || id<1)return null;
  const k=process.env.DISCOGS_CONSUMER_KEY, s=process.env.DISCOGS_CONSUMER_SECRET;
  const profile=await request("https://api.discogs.com/artists/"+id,k&&s?{Authorization:"Discogs key="+k+", secret="+s}:{});
  if(!profile||key(personName(profile.name))!==key(artist))return null;
  const names=arr=>list(arr).slice(0,30).map(x=>personName(x?.name)).filter(Boolean);
  return {intro:clean(profile.profile).replace(/\[(?:a|l|r|m)=([^\]]+)\]/gi,"$1").replace(/\[\/?[a-z]+\d*\]/gi,"").slice(0,1800),
    groups:names(profile.groups),members:names(profile.members),aliases:names(profile.aliases),url:"https://www.discogs.com/artist/"+id};
}

async function release(id, title, artist) {
  if (!/^[1-9]\d{0,10}$/.test(id)) return null;
  const k=process.env.DISCOGS_CONSUMER_KEY, s=process.env.DISCOGS_CONSUMER_SECRET;
  const data = await request("https://api.discogs.com/releases/"+id,k&&s?{Authorization:"Discogs key="+k+", secret="+s}:{});
  if(!data||String(data.id)!==id||key(title)!==key(data.title))return null;
  const names=list(data.artists).flatMap(a=>[a?.name,a?.anv]).filter(Boolean);
  const normalize=s=>key(personName(s).replace(/^the /i,"").replace(/, the$/i,""));
  if(names.length&&!names.some(n=>normalize(n)===normalize(artist))&&
    normalize(data.artists.map(a=>a.name).join(" "))!==normalize(artist)&&
    !(normalize(artist)==="variousartists"&&normalize(names[0])==="various"))return null;
  return pressingData(data);
}

// The digital listing is a last resort. Never infer vinyl sides from CD track numbers.
async function digitalListing(artist,title) {
  const result = await request("https://itunes.apple.com/search?"+new URLSearchParams({term:artist+" "+title,entity:"album",limit:12}));
  const match=list(result?.results).find(x=>x&&key(x.artistName)===key(artist)&&key(x.collectionName)===key(title));
  if(!match?.collectionId)return null;
  const listing=await request("https://itunes.apple.com/lookup?"+new URLSearchParams({id:match.collectionId,entity:"song",limit:200}));
  // Even entity=song may return bonus music videos with wrapperType=track.
  const tracks=list(listing?.results).filter(t=>t?.trackName && t.wrapperType==="track" &&
    t.kind==="song" && t.collectionId===match.collectionId)
    .map(t=>({title:t.trackName,artist:t.artistName,side:"",length:""}));
  return tracks.length?{tracks,digital:true,releaseUrl:match.collectionViewUrl,cover:clean(match.artworkUrl100).replace("100x100bb","600x600bb")}:null;
}

export function sourceMatch(page,subject,artist,kind) {
  if(typeof page?.extract!=="string" || !page.extract || page.pageprops?.disambiguation != null || page.missing != null) return false;
  const title=clean(page.title).replace(/\s+\([^()]+\)$/,"");
  if(!key(subject) || key(title)!==key(subject))return false;
  const lead=page.extract.slice(0,1100);
  if (kind==="artist") {
    // A band's name can also be the title of an album by its leader.
    if(/\b(?:is|was)\s+(?:(?:an?|the|debut|studio|live|jazz|compilation|second|first)\s+)*(?:album|song|single|EP|soundtrack)\b/i.test(lead.slice(0,220)))return false;
    return /\b(musician|band|singer|artist|jazz|producer|composer|songwriter|music|drummer|pianist|engineer|guitarist|vocalist|bassist|orchestra|rapper|duo|group|vocal)\b/i.test(lead.slice(0,400));
  }
  const type=kind==="track"?/\b(song|single|composition|instrumental|standard|track|ballad)\b/i:/\b(album|EP|soundtrack)\b/i;
  const leadType=lead.match(/\b(song|single|composition|instrumental|ballad|album|EP|soundtrack)\b/i)?.[1];
  if (leadType && !type.test(leadType) && /^(song|single|album|EP)$/i.test(leadType))return false;
  const artistKey=key(artist.replace(/^the /i,""));
  const words=s=>clean(s).toLowerCase().normalize("NFKD").replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}]+/gu," ").trim();
  return type.test(lead.split(/[.!?]\s/)[0].slice(0,450)) &&
    !!artistKey && (" "+words(lead)+" ").includes(" "+words(artist.replace(/^the /i,""))+" ");
}

// Keep each contextual passage connected to its actual article. Never
// extrapolate the politics of a place or era to an artist by date alone.
function contextFrom(blocks) {
  const topics=[
    ["Local scene",/\b(?:local (?:club|venue|radio)|music scene|musical community|underground scene|club circuit|music venues?|jazz clubs?|folk clubs?|neighbou?rhood|subculture|music halls?)\b/i],
    ["Politics & society",/\b(?:apartheid|government|censorship|political|politics|civil rights|racial|racism|segregation|anti-war|war|dictatorship|protests?|colonial|revolution|immigrat\w+|diaspora|election|social movement)\b/i],
    ["Money & work",/\b(?:unemployment|working.class|recession|inflation|economic|financial difficulties|poverty|strike action|royalties|recording budget|recording contract|economic crisis|trade unions?)\b/i],
    ["In conversation",/\b(?:in an? (?:\w+ ){0,3}interview|told (?:the |a )?[A-Z]|recalled in|according to|later recalled)\b/]
  ];
  const passages=blocks.flatMap(b=>b.lines);
  const used=new Set(), result=[];
  for(const [topic,test] of topics) {
    const text=passages.find(line=>!used.has(line) && line.length<950 && test.test(line));
    if(text){used.add(text);result.push({topic,text});}
  }
  return result;
}

// Accept only explicit, labeled scores from an album's ratings template.
// Keep native scales and named reviews separate. Ignore unsupported markup.
const refName = attrs => {
  const m=attrs.match(/\bname\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s/>]+))/i);
  return m?.[1]||m?.[2]||m?.[3]||"";
};
function safeHttp(value) {
  if(!/^https?:\/\/[^\s\\"'<>]+$/i.test(value))return "";
  try {
    const url=new URL(value.replace(/&amp;/g,"&"));
    if(url.username||url.password||!url.hostname.includes(".")||/(\.local|\.internal|\.localhost|\.\d+)$/i.test(url.hostname))return "";
    return url.href;
  } catch{return "";}
}

// A citation is a route back to the publisher. We never fetch these links,
// rate a record from their titles or present a review as an interview.
export function pressLinks(source) {
  if(typeof source!=="string")return [];
  const results=[],seen=new Set();
  const body=source.slice(0,750000).replace(/<!--[\s\S]*?-->/g,"");
  for(const cite of body.matchAll(/{{\s*cite[ _]+(web|news|magazine|journal|interview|podcast)\s*\|/ig)){
    const start=cite.index+cite[0].length;
    let end=start,depth=1;
    for(;end<Math.min(start+3200,body.length-1);end++){
      if(body.startsWith("{{",end)){depth++;end++;}
      else if(body.startsWith("}}",end)){if(--depth===0)break;end++;}
    }
    if(depth)continue;
    const fields=body.slice(start,end).replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g,"$2").replace(/\[\[|\]\]|''/g,"");
    const values=new Map();
    for(const pair of fields.split("|")){
      const m=pair.match(/^\s*([a-z]+)\s*=\s*([\s\S]+)$/i);
      if(m)values.set(m[1].toLowerCase(),clean(m[2]));
    }
    function value(...names){
      for(const name of names){
        const field=values.get(name);
        if(field && !/[{}<>[\]]/.test(field) && field.length<240)return field.replace(/&amp;/g,"&").replace(/&quot;/g,'"');
      }
      return "";
    }
    const url=safeHttp(values.get("url")||""),title=value("title");
    if(!url||seen.has(url)||!title||title.length<5||/official charts?|certifications?|sales chart|album chart|top 100|chart history|chart performance|singles chart/i.test(title))continue;
    const host=new URL(url).hostname.replace(/^www\./,"");
    if(/(^|\.)(?:wikipedia\.org|discogs\.com|musicbrainz\.org|apple\.com|spotify\.com|amazon\.com|charts\.org)$/i.test(host))continue;
    const publisher=value("work","website","newspaper","magazine","journal","publisher")||host;
    const kind=cite[1].toLowerCase()==="interview"||/\b(interview|conversation with|talks about|q&a)\b/i.test(title)?"Interview":
      /\breviews?\b/i.test(title)||/\/reviews?\//i.test(url)?"Review":"Source";
    const date=value("date","year");
    seen.add(url);
    results.push({url,title,publisher,kind,date:date.length<=25?date:""});
    if(results.length===64)break;
  }
  const priority={Interview:0,Review:1,Source:2};
  return results.sort((a,b)=>priority[a.kind]-priority[b.kind]).slice(0,8);
}

// Only follow a known genre article actually linked by the source infobox.
const scenes=["Zamrock","Israeli rock","Psychedelic rock","San Francisco sound","British Invasion","Garage rock","Acid rock","Punk rock",
  "Canterbury scene","Progressive rock","Folk rock","West Coast jazz","Modal jazz","Bebop","Jazz fusion","Cool jazz","Hard bop","Chicago blues",
  "Delta blues","Blues rock","Memphis soul","Northern soul","Soul music","Motown","Rocksteady","Reggae","Afrobeat","Highlife",
  "Glam rock","Britpop","Psychedelic soul","British blues","Outlaw country","Grunge","West Coast hip hop","East Coast hip hop"];
export function linkedScene(text) {
  if(typeof text!=="string")return "";
  const field=text.slice(0,12000).replace(/<!--[\s\S]*?-->/g,"").match(/(?:^|\n)\s*\|\s*genre[s]?\s*=\s*([\s\S]{1,800}?)(?=\n\s*\|\s*[a-z_ ]+=|\n\s*}}|$)/i)?.[1];
  if(!field)return "";
  const links=[...field.replace(/<ref\b[^>]*?(?:\/>|>[\s\S]*?<\/ref>)/gi,"").matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map(m=>key(m[1]));
  return scenes.find(title=>links.includes(key(title)))||"";
}
const sceneCache=new Map();
async function sceneInfo(title) {
  if(!scenes.includes(title))return null;
  const entry=sceneCache.get(title);
  if(entry?.until>Date.now())return entry.content;
  const content=(async()=>{
    const response=await request(wiki+new URLSearchParams({action:"query",format:"json",prop:"extracts",explaintext:1,titles:title}));
    const page=Object.values(response?.query?.pages||{}).find(p=>p?.title===title);
    if(typeof page?.extract!=="string"||!(page.pageid>0))return null;
    const [intro,...sections]=page.extract.split(/\n(?=={2,})/);
    const history=sections.find(section=>/^=+\s*(?:origins?|early|development|history|background|roots|beginnings)/i.test(section));
    const paragraph=text=>String(text||"").split(/\n+/).map(clean).find(s=>s.length>70&&s.length<1500&&!s.startsWith("="));
    const text=paragraph(history)||paragraph(intro);
    return text?{title,text,url:"https://en.wikipedia.org/?curid="+Number(page.pageid)}:null;
  })();
  sceneCache.set(title,{until:Date.now()+3600000,content});
  const scene=await content;
  if(!scene)sceneCache.delete(title);
  return scene;
}

function referenceUrl(body) {
  const href=body.match(/\|\s*url\s*=\s*(https?:\/\/[^\s|}}\]<>]+)/i)?.[1] ||
    body.match(/\[(https?:\/\/[^\]\s<>|}]+)/i)?.[1];
  return safeHttp(href||"");
}
function scoreLabel(raw,mc) {
  const text=clean(raw).replace(/''/g,"").replace(/&minus;|−/g,"-");
  const stars=text.match(/^{{\s*(?:rating|stars?)\s*\|\s*(\d+(?:\.\d+)?)\s*\|\s*(\d+)(?:\s*\|[^{}]*)?\s*}}$/i);
  if(stars && +stars[2]>0 && +stars[1]<=+stars[2])return stars[1]+"/"+stars[2];
  if(mc && /^(?:100|\d{1,2})$/.test(text))return text+"/100";
  if(/^[A-F][+-]?$/.test(text)||/^\d{1,3}(?:\.\d+)?(?:\s*\/\s*\d{1,3}|%)$/.test(text))return text;
  return "";
}
function ratingsFields(source) {
  // Split on pipes only at the outer level. A reviewer or score can have
  // nested links, notes and star templates each with their own pipes.
  const fields=new Map();
  let start=0,depth=0;
  for(let i=0;i<Math.min(source.length,24000);i++){
    const pair=source.slice(i,i+2);
    if(pair==="{{"||pair==="[["){depth++;i++;continue;}
    if(!depth&&(source[i]==="|"||pair==="}}")){
      const m=source.slice(start,i).match(/^\s*(MC|rev\d+(?:score)?)\s*=\s*([\s\S]*)$/i);
      if(m)fields.set(m[1].toLowerCase(),m[2].trim());
      if(pair==="}}")return fields;
      start=i+1;
    }
    if(pair==="}}"||pair==="]]"){depth--;i++;}
  }
  return new Map();
}
export function publishedScores(raw) {
  if(typeof raw!=="string")return [];
  const text=raw.slice(0,750000).replace(/<!--[\s\S]*?-->/g,"");
  const named=new Map(), refs=[];
  const normalized=text.replace(/<ref\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ref\s*>)/gi,(_,attrs,body)=>{
    const name=refName(attrs);
    const href=referenceUrl(body||"");
    if(name&&body&&href)named.set(name,href);
    refs.push({name,href});
    return "@ref"+(refs.length-1)+"@";
  });
  const ratings=normalized.match(/{{\s*(?:album[ _]+ratings|album[ _]+reviews|music[ _]+ratings)\s*(?=\|)/i);
  if(!ratings)return [];
  const fields=ratingsFields(normalized.slice(ratings.index+ratings[0].length));
  const results=[];
  for(const [id,field] of fields){
    if(id!=="mc"&&!/^rev\d+$/.test(id))continue;
    const review=id==="mc"?"Metacritic":field;
    const score=id==="mc"?field:fields.get(id+"score")||"";
    const links=[];
    const read=value=>clean(value.replace(/@ref(\d+)@/g,(_,n)=>{
      const ref=refs[n];
      if(ref)links.push(ref.href||named.get(ref.name));
      return "";
    }));
    const value=scoreLabel(read(score),id==="mc");
    const critic=read(review).replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g,"$2").replace(/\[\[|\]\]|''/g,"");
    if(!value||!critic||critic.length>90||/[{}|<>[\]]/.test(critic))continue;
    results.push({critic,score:value,url:links.find(Boolean)||""});
  }
  return results;
}

function reception(blocks) {
  const notes=[];
  for(const [topic,heading,search] of [
    ["Critical reception",/critical reception|response|reviews|critical appraisal|critical reaction|^reception$/i,/review|critic|acclaim|praised|wrote|magazine|publication|assessment/i],
    ["Musicians’ responses",/legacy|influence|reception|impact|tributes|inspiration/i,/\b(?:singer|vocalist|musician|pianist|guitarist|drummer|songwriter|rapper|bassist|composer|band)\b.*\b(?:said|described|called|cited|influence|praised|recalled|named|ranked|credited|wrote)\b/i],
    ["On the road",/background|history|recording|tour|formation|development|career/i,/\b(?:tour|toured|touring|tour dates|supporting act|road band|concerts?|previous album)\b/i],
    ["At release",/release|distribution|commercial performance|promotion/i,/\b(?:released|issued|debuted|shipped|launched|chart|copies|radio)\b/i]
  ]){
    const text=blocks.filter(b=>heading.test(b.topic)).flatMap(b=>b.lines)
      .find(line=>line.length<1600 && search.test(line) && !notes.some(n=>n.text===line));
    if(text)notes.push({topic,text});
  }
  return notes;
}

// Use only the main program, avoiding bonus discs and reissue supplements.
// A track listing attributed to an article is never pressing evidence.
export function articleListing(raw){
  if(typeof raw!=="string")return [];
  const text=raw.slice(0,750000).replace(/<!--[\s\S]*?-->/g,"");
  const section=text.match(/(?:^|\n)==\s*Track list(?:ing)?\s*==[\s\S]*?(?=\n==[^=]|$)/i)?.[0];
  if(!section)return [];
  const tracks=[];
  for(const row of section.split(/\n/)){
    if(/^(?:=+|\|\s*(?:headline|title)\s*=).*?(?:bonus|deluxe|expanded|anniversary|reissue|remaster|edition|alternate|additional)/i.test(row))break;
    const hit=row.match(/^\s*\|\s*title\s*\d+\s*=\s*([^\n]+)$/i);
    if(!hit)continue;
    const title=clean(hit[1].replace(/<ref.*$/i,"").replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g,"$2").replace(/\[\[|\]\]|''/g,""));
    if(!title||/[|{}<>]/.test(title)||title.length>180)return [];
    tracks.push({title,side:""});
  }
  return tracks.length>=2?tracks.slice(0,80):[];
}

export function articleData(page,kind,listing=[]) {
  const raw=page?.revisions?.[0]?.slots?.main?.["*"];
  const [intro,...sections]=(typeof page?.extract==="string"?page.extract:"").split(/\n(?=={2,})/);
  const paragraphs=text=>text.split(/\n+/).map(clean).filter(s=>s.length>60 && s.length<2600);
  const blocks=sections.map(section=>{
    const [heading,...body]=section.split("\n");
    return {topic:heading.replace(/=/g,"").trim(),lines:paragraphs(body.join("\n"))};
  }).filter(s=>s.lines.length);
  const order = kind==="artist"? /early|career|history|musical|style|influence/i : /recording|studio|production|composition|writing|development|background|music|inspiration|session|arrangement/i;
  const highlights=blocks.filter(x=>order.test(x.topic)).slice(0,4).map(x=>({topic:x.topic,text:x.lines[0]}));
  const events=new Set(), timeline=[];
  if(kind==="album"){
    for(const para of [intro,...blocks.filter(x=>order.test(x.topic)).flatMap(x=>x.lines)]){
      for(const sentence of para.split(/(?<=[.?!])\s+(?=[A-Z])/)){
        const date = sentence.match(/\b(?:19|20)\d\d\b/g);
        if(date?.length!==1 || sentence.length>350 || events.has(clean(sentence)) || !/\b(recorded|began|sessions|studio|formed|released|signed|recording|overdubs|joined|mixed|produced)\b/i.test(sentence))continue;
        events.add(clean(sentence));
        timeline.push({date:date[0],event:clean(sentence)});
      }
    }
  }
  // A chapter may discuss a track that never got a standalone article.
  // Require the literal title in quotation marks, and keep the album attribution.
  const mentions=[];
  const program=kind==="album"&&!listing.length?articleListing(raw):[];
  if(program.length)listing=program;
  if(kind==="album"&&listing.length){
    const music=blocks.filter(b=>order.test(b.topic)||/song|lyrics|style|arrangement|reception/i.test(b.topic));
    for(const row of listing.slice(0,80)){
      const title=clean(row.title);
      if(!title)continue;
      const needle='"'+title.toLowerCase()+'"';
      const para=music.flatMap(b=>b.lines).find(line=>line.toLowerCase().replace(/[“”]/g,'"').includes(needle));
      if(para)mentions.push({title,text:para});
    }
  }
  const studio=blocks.filter(b=>/recording|studio|production|composition|writing|session/i.test(b.topic))
    .flatMap(b=>b.lines).filter(line=>line.length<1200);
  const action=/\b(?:insisted|decided|suggested|asked|wanted|refused|accidentally|instead|experimented|improvised|originally|first take|overdubbed|replaced|abandoned|argued|disagreed|mistake|scrapped|discovered|recalled|backwards)\b/i;
  const story=kind==="album"?(studio.find(line=>action.test(line))||studio[0]):"";
  const personnel=kind==="album"?blocks.filter(b=>/personnel|musicians/i.test(b.topic))
    .flatMap(b=>b.lines).filter(x=>x.length<350&&/ [–—-] /.test(x)).slice(0,40):[];
  return {program,story,personnel,mentions,title:page?.title,url:page?.pageid>0?"https://en.wikipedia.org/?curid="+Number(page.pageid):"",
    citations:pressLinks(raw),genre:linkedScene(raw),
    reception:reception(blocks),scores:kind==="album"?publishedScores(raw):[],
    intro:paragraphs(intro)[0]||"", context:contextFrom(blocks), highlights,timeline:timeline.sort((a,b)=>a.date.localeCompare(b.date)).slice(0,6)};
}

async function article(subject,artist,kind,listing=[]) {
  if(!subject || /[|[\]{}]/.test(subject+artist))return null;
  const suffix=kind==="track"?"song":"album";
  const titles=kind==="artist"?[subject,subject+" (musician)",subject+" (band)",subject+" (singer)"]:
    [subject+" ("+artist+" "+suffix+")",subject+" ("+suffix+")",subject];
  const query=params=>request(wiki+new URLSearchParams({action:"query",format:"json",redirects:1,explaintext:1,...params}));
  const leads=await query({prop:"extracts|pageprops",exintro:1,exlimit:5,titles:titles.join("|")});
  const lead=Object.values(leads?.query?.pages||{}).find(p=>sourceMatch(p,subject,artist,kind));
  if(!(lead?.pageid>0))return null;
  const extra={prop:"extracts|revisions",rvprop:"content",rvslots:"main"};
  const full=await query({prop:"extracts",pageids:lead.pageid,...extra});
  const page=full?.query?.pages?.[lead.pageid];
  return articleData(page?.extract?page:lead,kind,listing);
}

export default async function session(req) {
  const params=new URL(req.url).searchParams;
  const field=name=>clean(params.get(name)).slice(0,180);
  const artist=personName(field("artist")),title=field("title"),track=field("track"),person=field("person");
  if(req.method!=="GET" || !artist || !title)return Response.json({ok:false},{status:400});
  let result;
  if(person)result={person:await article(person,"","artist")};
  else if(track)result={track:await article(track,artist,"track")};
  else {
    const [data,album,bio]=await Promise.all([
      release(field("release"),title,artist).then(r=>r?.tracks?.length || field("listed")==="1"?r:digitalListing(artist,title).then(d=>d||r)),
      article(title,artist,"album"),article(artist,"","artist")
    ]);
    const [profile,scene]=await Promise.all([
      (!bio?.intro&&!album?.highlights?.length) ? artistProfile(data?.artistId,artist) : null,
      sceneInfo(album?.genre||bio?.genre)
    ]);
    result={data,album,bio,profile,scene};
  }
  const ok=Object.values(result).some(Boolean);
  return Response.json({...result,ok},{headers:{"Cache-Control":ok?"public, max-age=3600":"no-store"}});
}

// The background reader checks every title in ordinary LPs. Use batched
// leads to avoid one request per song, then follow the best matches to
// full recording notes. The interactive reader can expand any other title.
const songName=s=>clean(s).replace(/\s*[(\[]?(?:[-–]\s*)?(?:(?:19|20)\d\d\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d\d)?[)\]]?$/i,"");
async function songsFor(rows,artist,album){
  const output=[],started=Date.now();
  const seen=new Set();
  let expanded=0;
  for(let i=0;i<Math.min(rows.length,48)&&Date.now()-started<65000;i+=4){
    const group=rows.slice(i,i+4).filter(t=>t?.title&&t.title.length<=140&&!/[|[\]{}]/.test(t.title));
    const titles=group.flatMap(t=>[songName(t.title)+" (song)",songName(t.title),songName(t.title)+" ("+(t.artist||artist)+" song)"]);
    if(!titles.length)continue;
    const leads=await request(wiki+new URLSearchParams({action:"query",format:"json",redirects:1,explaintext:1,prop:"extracts|pageprops",
      exintro:1,exlimit:titles.length,titles:titles.join("|")}));
    const pages=Object.values(leads?.query?.pages||{});
    for(const t of group){
      const performer=t.artist||artist;
      const id=key(performer)+"/"+key(t.title);
      if(seen.has(id))continue;
      seen.add(id);
      const page=pages.find(p=>sourceMatch(p,songName(t.title),performer,"track"));
      const mention=album?.mentions?.find(row=>key(row.title)===key(t.title));
      if(!page&&!mention)continue;
      let article;
      if(page?.pageid>0){
        let full;
        if(expanded<8){
          expanded++;
          const r=await request(wiki+new URLSearchParams({action:"query",format:"json",prop:"extracts|revisions",explaintext:1,
            pageids:page.pageid,rvprop:"content",rvslots:"main"}));
          full=r?.query?.pages?.[page.pageid];
        }
        article=articleData(full?.extract?full:page,"track");
        article.expanded=!!full?.extract;
      }
      output.push({title:t.title,artist:performer,article,passage:mention?.text});
    }
  }
  return output;
}

// Some jazz records are catalogued under an ensemble on the sleeve and a
// musician in reference works. Require an exact name and a performing credit
// on the verified pressing. Never change the release or its track credits.
function ensembleMusician(artist,data){
  const match=artist.match(/^(?:The )?(.+?) (?:Duo|Trio|Quartet|Quintet|Sextet|Septet|Octet|Orchestra)$/i);
  if(!match||!match[1].includes(" "))return "";
  const credit=list(data?.people).find(p=>key(p.name)===key(match[1])&&
    /\b(?:piano|saxophone|trumpet|bass|guitar|drums|vibraphone|trombone|flute|clarinet|organ|violin|vocals|leader|conductor)\b/i.test(p.role));
  return credit?.name||"";
}

export async function researchEdition(q){
  const artist=personName(q.artist),title=q.title;
  let [data,bio]=await Promise.all([
    release(q.release,title,artist).then(async row=>row?.tracks?.length?row:(await digitalListing(artist,title))||row),
    article(artist,"","artist")
  ]);
  let album=await article(title,artist,"album",data?.tracks||[]);
  const musician=ensembleMusician(artist,data);
  if(musician&&(!album||!bio)){
    [album,bio]=await Promise.all([
      album||article(title,musician,"album",data.tracks),
      bio||article(musician,"","artist")
    ]);
  }
  if(!data?.tracks?.length&&album?.program?.length)data={...data,tracks:album.program,articleListing:true,releaseUrl:album.url};
  const rows=data?.tracks||[];
  const [profile,scene,tracks]=await Promise.all([
    !bio?.intro||!album?.highlights?.length?artistProfile(data?.artistId,artist):null,
    sceneInfo(album?.genre||bio?.genre),songsFor(rows,artist,album)
  ]);
  if(album)delete album.mentions;
  return {ok:!!(data||album||bio||profile),data,album,bio,profile,scene,tracks};
}
