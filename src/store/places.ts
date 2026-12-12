import { withoutAccents } from "../strings.ts";

/**
 * Places, for telling the place in a resume heading from the company beside it (facts-import.ts). A place ends with
 * a state, province or country ("Austin, TX", "Pune, Maharashtra", "Leeds, UK"), or is a city well known enough to
 * be written alone ("London", "Lagos"). Each is tagged with its country, so "Acme Pay New York, NY" can be split
 * where a city of that country starts and "Booz Allen Hamilton, VA" is not. A place missing here is still read
 * when the heading's shape shows it; when the shape cannot tell, the import marks the entry for the user to check.
 */

type Country = string;

/** Codes written in capitals ("IL", "ON", "UK", "U.S.A.", "FCT"), with the country each belongs to. */
const CODES = new Map<string, Country>();
/** Names of states, provinces, regions and countries, lowercased, with their country. */
const REGIONS = new Map<string, Country>();
/** Cities that are often written with no region after them, lowercased, with the countries that have one so named. */
const CITIES = new Map<string, Set<Country>>();

const key = (text: string): string => withoutAccents(text).toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();

function regions(country: Country, list: string): void {
  for (const entry of list.split("|")) {
    // "IL Illinois": a code, then the name.
    const coded = /^([A-Z]{2}) (.+)$/.exec(entry);
    if (coded) CODES.set(coded[1]!, country);
    REGIONS.set(key(coded ? coded[2]! : entry), country);
  }
}

function cities(country: Country, list: string): void {
  for (const name of list.split("|")) {
    const k = key(name);
    const set = CITIES.get(k) ?? new Set<Country>();
    set.add(country);
    CITIES.set(k, set);
  }
}

regions(
  "us",
  "AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming|DC District of Columbia|PR Puerto Rico|USA|United States|United States of America",
);
regions(
  "ca",
  "AB Alberta|BC British Columbia|MB Manitoba|NB New Brunswick|NL Newfoundland and Labrador|NS Nova Scotia|NT Northwest Territories|NU Nunavut|ON Ontario|PE Prince Edward Island|QC Quebec|SK Saskatchewan|YT Yukon|Newfoundland|Canada",
);
regions(
  "gb",
  "United Kingdom|Great Britain|Britain|England|Scotland|Wales|Northern Ireland|Greater London|Greater Manchester|West Yorkshire|South Yorkshire|North Yorkshire|East Yorkshire|West Midlands|East Midlands|Merseyside|Tyne and Wear|Kent|Surrey|Essex|Sussex|East Sussex|West Sussex|Hampshire|Berkshire|Hertfordshire|Middlesex|Oxfordshire|Cambridgeshire|Lancashire|Cheshire|Devon|Cornwall|Norfolk|Suffolk|Nottinghamshire|Leicestershire|Derbyshire|Staffordshire|Warwickshire|Gloucestershire|Somerset|Dorset|Wiltshire|Lincolnshire|Northamptonshire|Buckinghamshire|Bedfordshire|County Durham|Northumberland|Cumbria",
);
regions(
  "in",
  "India|Andhra Pradesh|Arunachal Pradesh|Assam|Bihar|Chhattisgarh|Goa|Gujarat|Haryana|Himachal Pradesh|Jharkhand|Karnataka|Kerala|Madhya Pradesh|Maharashtra|Manipur|Meghalaya|Mizoram|Nagaland|Odisha|Orissa|Punjab|Rajasthan|Sikkim|Tamil Nadu|Telangana|Tripura|Uttar Pradesh|Uttarakhand|West Bengal|Delhi|NCR|Delhi NCR|Chandigarh|Puducherry|Pondicherry|Jammu and Kashmir|Ladakh",
);
// Nigeria's states are written "Oyo State"; Lagos and the capital territory are often written alone.
regions(
  "ng",
  [
    "Nigeria|Lagos|FCT|Federal Capital Territory|FCT Abuja",
    ..."Abia|Adamawa|Akwa Ibom|Anambra|Bauchi|Bayelsa|Benue|Borno|Cross River|Delta|Ebonyi|Edo|Ekiti|Enugu|Gombe|Imo|Jigawa|Kaduna|Kano|Katsina|Kebbi|Kogi|Kwara|Lagos|Nasarawa|Niger|Ogun|Ondo|Osun|Oyo|Plateau|Rivers|Sokoto|Taraba|Yobe|Zamfara"
      .split("|")
      .map((state) => `${state} State`),
  ].join("|"),
);
// Codes for whole countries, written in capitals and sometimes with dots.
for (const [code, country] of [["US", "us"], ["USA", "us"], ["UK", "gb"], ["GB", "gb"], ["UAE", "ae"], ["FCT", "ng"], ["NCR", "in"]] as const) CODES.set(code, country);

// Every other country, each its own.
for (const name of (
  "Afghanistan|Albania|Algeria|Andorra|Angola|Antigua and Barbuda|Argentina|Armenia|Australia|Austria|Azerbaijan|Bahamas|Bahrain|Bangladesh|Barbados|Belarus|Belgium|Belize|Benin|Bhutan|Bolivia|Bosnia and Herzegovina|Botswana|Brazil|Brunei|Bulgaria|Burkina Faso|Burundi|Cabo Verde|Cape Verde|Cambodia|Cameroon|Central African Republic|Chad|Chile|China|Colombia|Comoros|Congo|Costa Rica|Cote d'Ivoire|Ivory Coast|Croatia|Cuba|Cyprus|Czechia|Czech Republic|Democratic Republic of the Congo|DR Congo|Denmark|Djibouti|Dominica|Dominican Republic|Ecuador|Egypt|El Salvador|Equatorial Guinea|Eritrea|Estonia|Eswatini|Ethiopia|Fiji|Finland|France|Gabon|Gambia|The Gambia|Germany|Ghana|Greece|Grenada|Guatemala|Guinea|Guinea-Bissau|Guyana|Haiti|Honduras|Hong Kong|Hungary|Iceland|Indonesia|Iran|Iraq|Ireland|Israel|Italy|Jamaica|Japan|Jordan|Kazakhstan|Kenya|Kosovo|Kuwait|Kyrgyzstan|Laos|Latvia|Lebanon|Lesotho|Liberia|Libya|Liechtenstein|Lithuania|Luxembourg|Madagascar|Malawi|Malaysia|Maldives|Mali|Malta|Mauritania|Mauritius|Mexico|Moldova|Monaco|Mongolia|Montenegro|Morocco|Mozambique|Myanmar|Namibia|Nepal|Netherlands|The Netherlands|New Zealand|Nicaragua|Niger|North Macedonia|Norway|Oman|Pakistan|Palestine|Panama|Papua New Guinea|Paraguay|Peru|Philippines|Poland|Portugal|Qatar|Romania|Russia|Rwanda|Saudi Arabia|Senegal|Serbia|Seychelles|Sierra Leone|Singapore|Slovakia|Slovenia|Somalia|South Africa|South Korea|Korea|South Sudan|Spain|Sri Lanka|Sudan|Suriname|Sweden|Switzerland|Syria|Taiwan|Tajikistan|Tanzania|Thailand|Togo|Trinidad and Tobago|Tunisia|Turkey|Turkiye|Turkmenistan|Uganda|Ukraine|United Arab Emirates|Uruguay|Uzbekistan|Venezuela|Vietnam|Yemen|Zambia|Zimbabwe"
).split("|")) {
  if (!REGIONS.has(key(name))) REGIONS.set(key(name), key(name));
}

cities(
  "us",
  "New York|New York City|NYC|Brooklyn|Manhattan|Los Angeles|Chicago|Houston|Phoenix|Philadelphia|San Antonio|San Diego|Dallas|San Jose|Austin|Jacksonville|Fort Worth|Columbus|Charlotte|San Francisco|Indianapolis|Seattle|Denver|Washington|Boston|El Paso|Nashville|Detroit|Oklahoma City|Portland|Las Vegas|Memphis|Louisville|Baltimore|Milwaukee|Albuquerque|Tucson|Fresno|Sacramento|Kansas City|Mesa|Atlanta|Omaha|Colorado Springs|Raleigh|Miami|Long Beach|Virginia Beach|Oakland|Minneapolis|Saint Paul|St Paul|Tulsa|Tampa|Arlington|New Orleans|Cleveland|Pittsburgh|Cincinnati|St Louis|Saint Louis|Orlando|Salt Lake City|Richmond|Buffalo|Rochester|Madison|Des Moines|Boise|Spokane|Peoria|Springfield|Grand Rapids|Cedar Rapids|Anchorage|Honolulu|Newark|Jersey City|Hartford|Providence|Birmingham|Durham|Ann Arbor|Palo Alto|Mountain View|Sunnyvale|Cambridge|Plano|Irvine|Scottsdale|Chandler|Henderson|Reno|Lincoln|Wichita|Little Rock|Baton Rouge|Knoxville|Chattanooga|Greensboro|Charleston|Savannah|Birmingham|Dayton|Akron|Toledo|Fort Lauderdale|Jacksonville|Tallahassee|St Petersburg|Bakersfield|Riverside|Stockton|Anaheim|Santa Ana|Pasadena|Berkeley|Evanston|Naperville|Aurora|Bellevue|Tacoma|Olympia|Salem|Eugene",
);
cities("ca", "Toronto|Montreal|Vancouver|Calgary|Edmonton|Ottawa|Winnipeg|Quebec City|Hamilton|Kitchener|Waterloo|London|Victoria|Halifax|Saskatoon|Regina|Mississauga|Brampton|Surrey|Burnaby|Markham|Richmond|Windsor|Kingston|Oshawa|Barrie|Guelph|St John's|Fredericton|Moncton|Charlottetown|Whitehorse|Yellowknife|Kelowna|Laval|Gatineau");
cities(
  "gb",
  "London|Manchester|Birmingham|Leeds|Glasgow|Edinburgh|Liverpool|Bristol|Sheffield|Newcastle|Newcastle upon Tyne|Nottingham|Leicester|Cardiff|Belfast|Coventry|Bradford|Southampton|Portsmouth|Reading|Cambridge|Oxford|Brighton|Aberdeen|Dundee|Swansea|York|Milton Keynes|Norwich|Exeter|Plymouth|Derby|Stoke-on-Trent|Wolverhampton|Sunderland|Hull|Bath|Leicester|Luton|Northampton|Preston|Bolton|Wakefield|Huddersfield|Middlesbrough|Peterborough|Ipswich|Slough|Watford|Croydon|Salford|Durham|Lancaster|Chester|Canterbury|Gloucester|Cheltenham|Inverness|Stirling|Perth|Windsor|Richmond",
);
cities(
  "in",
  "Mumbai|Bombay|Delhi|New Delhi|Bengaluru|Bangalore|Hyderabad|Chennai|Madras|Kolkata|Calcutta|Pune|Ahmedabad|Jaipur|Surat|Lucknow|Kanpur|Nagpur|Indore|Bhopal|Patna|Vadodara|Coimbatore|Kochi|Cochin|Thiruvananthapuram|Trivandrum|Visakhapatnam|Mysuru|Mysore|Chandigarh|Noida|Greater Noida|Gurugram|Gurgaon|Mangaluru|Mangalore|Bhubaneswar|Guwahati|Dehradun|Ludhiana|Nashik|Vijayawada|Madurai|Navi Mumbai|Thane|Ghaziabad|Faridabad|Agra|Varanasi|Ranchi|Raipur|Jodhpur|Udaipur|Amritsar|Hubli|Belgaum|Tiruchirappalli|Trichy|Salem|Vellore|Warangal|Goa|Panaji",
);
cities(
  "ng",
  "Lagos|Abuja|Ibadan|Kano|Port Harcourt|Benin City|Kaduna|Enugu|Onitsha|Aba|Ilorin|Jos|Abeokuta|Owerri|Uyo|Calabar|Warri|Akure|Ikeja|Lekki|Victoria Island|Yaba|Surulere|Ikoyi|Apapa|Asaba|Osogbo|Maiduguri|Sokoto|Zaria|Ile-Ife|Ado-Ekiti|Makurdi|Minna|Bauchi|Yola|Lokoja|Abakaliki|Umuahia|Awka|Nnewi|Ota|Sagamu",
);
cities(
  "other",
  "Accra|Kumasi|Nairobi|Mombasa|Kampala|Kigali|Dar es Salaam|Addis Ababa|Johannesburg|Cape Town|Durban|Pretoria|Cairo|Dubai|Abu Dhabi|Doha|Riyadh|Singapore|Kuala Lumpur|Hong Kong|Shanghai|Beijing|Tokyo|Seoul|Manila|Jakarta|Bangkok|Karachi|Lahore|Islamabad|Dhaka|Colombo|Kathmandu|Sydney|Melbourne|Brisbane|Perth|Auckland|Wellington|Dublin|Cork|Paris|Berlin|Munich|Hamburg|Frankfurt|Amsterdam|Rotterdam|Brussels|Zurich|Geneva|Vienna|Stockholm|Copenhagen|Oslo|Helsinki|Madrid|Barcelona|Lisbon|Rome|Milan|Warsaw|Prague|Budapest|Athens|Istanbul|Tel Aviv|Mexico City|Sao Paulo|Rio de Janeiro|Buenos Aires|Bogota|Lima|Santiago|Kingston",
);

/** "Remote", "Hybrid", "On-site", "Remote (US)": a place that is a way of working. */
export const REMOTE = /^(?:fully\s+)?(?:remote|hybrid|on-?site|in-?office|work from home|wfh)(?:\s*\([^)]*\))?$/i;

/** The country a state, province, region or country belongs to, or null when the text is not one. */
export function regionOf(text: string): Country | null {
  const t = text.trim();
  // A code counts only in capitals, so "in", "or" and "me" stay words.
  if (/^[A-Z](?:\.?[A-Z]){1,3}\.?$/.test(t)) return CODES.get(t.replace(/\./g, "")) ?? null;
  if (!/^\p{Lu}/u.test(t)) return null;
  return REGIONS.get(key(t)) ?? null;
}

/** The countries that have a well-known city of this name, or null when it is not one. */
export function cityOf(text: string): ReadonlySet<Country> | null {
  const t = text.trim();
  if (!/^\p{Lu}/u.test(t)) return null;
  return CITIES.get(key(t)) ?? null;
}

/** True when a city of this name is in the region's country ("New York" and "NY"; not "Hamilton" and "VA"). */
export function cityIn(city: string, region: string): boolean {
  const country = regionOf(region);
  const countries = cityOf(city);
  return country !== null && countries !== null && countries.has(country);
}
