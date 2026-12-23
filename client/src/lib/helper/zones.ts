/**
 * Clocks that are not the creator's own: "8 pm California time". A show is
 * booked in their own time, so another place's hour has to be asked about.
 */
const PLACES: Record<string, string> = {
  'America/New_York': 'eastern|est|edt|et|east coast|new york|nyc|new jersey|boston|massachusetts|philadelphia|philly|washington dc|virginia|north carolina|south carolina|carolina|georgia|atlanta|florida|miami|orlando|ohio|detroit|michigan|maryland|baltimore|pennsylvania',
  'America/Chicago': 'central|cst|cdt|ct|chicago|illinois|texas|houston|dallas|austin|san antonio|minnesota|wisconsin|louisiana|new orleans|oklahoma|missouri|memphis|nashville|alabama|mississippi|arkansas|iowa',
  'America/Denver': 'mountain|mst|mdt|mt|denver|colorado|utah|new mexico|wyoming|montana',
  'America/Los_Angeles': 'pacific|pst|pdt|pt|west coast|california|cali|los angeles|la|san francisco|san diego|seattle|las vegas|vegas|nevada|oregon|portland',
  'America/Phoenix': 'arizona|phoenix', 'Pacific/Honolulu': 'hawaii|honolulu', 'America/Anchorage': 'alaska|anchorage',
  'America/Toronto': 'toronto|montreal|ottawa', 'America/Vancouver': 'vancouver', 'America/Mexico_City': 'mexico|mexico city', 'America/Jamaica': 'jamaica|kingston', 'America/Puerto_Rico': 'puerto rico',
  'America/Bogota': 'colombia|bogota', 'America/Lima': 'peru|lima', 'America/Santiago': 'chile', 'America/Argentina/Buenos_Aires': 'argentina|buenos aires', 'America/Sao_Paulo': 'brazil|sao paulo|rio',
  'Europe/London': 'london|uk|england|scotland|wales|britain|british|bst', 'Europe/Dublin': 'ireland|dublin', 'Europe/Lisbon': 'portugal|lisbon',
  'Europe/Paris': 'cet|cest|central european|paris|france|germany|berlin|spain|madrid|barcelona|italy|rome|milan|netherlands|amsterdam|belgium|brussels|switzerland|sweden|stockholm|norway|oslo|denmark|poland|austria|vienna',
  'Europe/Athens': 'greece|athens|ukraine|kyiv|romania|finland', 'Europe/Istanbul': 'turkey|istanbul', 'Europe/Moscow': 'russia|moscow',
  'Africa/Lagos': 'nigeria|lagos', 'Africa/Accra': 'ghana|accra', 'Africa/Nairobi': 'kenya|nairobi', 'Africa/Johannesburg': 'south africa|johannesburg|cape town', 'Africa/Cairo': 'egypt|cairo', 'Africa/Casablanca': 'morocco',
  'Asia/Jerusalem': 'israel', 'Asia/Riyadh': 'saudi|saudi arabia', 'Asia/Dubai': 'dubai|abu dhabi|uae', 'Asia/Karachi': 'pakistan|karachi', 'Asia/Kolkata': 'india|indian|mumbai|delhi|bangalore|ist',
  'Asia/Dhaka': 'bangladesh|dhaka', 'Asia/Bangkok': 'thailand|bangkok|vietnam', 'Asia/Jakarta': 'indonesia|jakarta', 'Asia/Singapore': 'singapore|malaysia', 'Asia/Manila': 'philippines|manila',
  'Asia/Shanghai': 'china|beijing|shanghai|hong kong|taiwan', 'Asia/Seoul': 'korea|seoul|kst', 'Asia/Tokyo': 'japan|tokyo|jst',
  'Australia/Sydney': 'australia|sydney|melbourne|aest|aedt', 'Australia/Brisbane': 'brisbane', 'Australia/Perth': 'perth', 'Pacific/Auckland': 'new zealand|auckland',
};
const ZONE_OF: Record<string, string> = { gmt: 'UTC', utc: 'UTC' };
for (const [zone, names] of Object.entries(PLACES)) for (const n of names.split('|')) ZONE_OF[n] = zone;
const NAMES = Object.keys(ZONE_OF).sort((a, b) => b.length - a.length).join('|');

/** Words before "time" that make it a kind of time, not a place. */
const NOT_A_PLACE = new Set(('my your our local their his her the this that a an any some same every each first last next one long big good hard free quality down over half prime real old '
  + 'story tea play nap bed bath game gaming party snack craft art quiet family fun lunch dinner breakfast brunch supper movie music question reading prayer wine coffee circle show air run start end chill hang girl me us '
  + 'summer winter spring fall holiday christmas makeup dance singing cooking paint painting class live stream work rest screen face hammer crunch full part all life in on of at for with no right what').split(' '));

const HOUR = '(?:am|pm|oclock|\\d{1,2}(?::\\d\\d)?)';
const NAMED = new RegExp(`\\b(${HOUR} (?:in |on )?(?:the )?)(${NAMES})(?:(?: standard| daylight)? time\\b|(?= (?:#|\\d|on|for|this|next|every|tomorrow|today|tonight|with|about|and|or|please)|$))`);
const ANYWHERE = new RegExp(`\\b()(${NAMES})(?: standard| daylight)? time\\b`);
const UNKNOWN = /\b((?:am|pm|oclock) (?:in )?)((?:[^\s#]+ )?([^\s#]+)) time\b/;

/** Another place's clock in the line: where it says so, and whether it is the creator's own after all. */
export function zoneIn(line: string, now: Date): { from: number; to: number; own: boolean } | null {
  const m = NAMED.exec(line) ?? ANYWHERE.exec(line);
  if (m) return { from: m.index + m[1].length, to: m.index + m[0].length, own: ownZone(m[2], now) };
  const u = UNKNOWN.exec(line);
  if (u && !NOT_A_PLACE.has(u[3])) return { from: u.index + u[1].length, to: u.index + u[0].length, own: false };
  return null;
}

/** Minutes this place is ahead of UTC at a moment. */
function ahead(zone: string, at: Date): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at.getTime()) / 60_000);
}

/** Is this clock the creator's own, all year round? */
export function ownZone(said: string, now: Date): boolean {
  if (said === 'gmt' || said === 'utc') return now.getTimezoneOffset() === 0;
  const short = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(now).find((p) => p.type === 'timeZoneName')?.value.toLowerCase();
  if (short === said) return true;
  const zone = ZONE_OF[said];
  if (!zone) return false;
  try {
    return [new Date(now.getFullYear(), 0, 15), new Date(now.getFullYear(), 6, 15)].every((d) => ahead(zone, d) === -d.getTimezoneOffset());
  } catch { return false; }
}
