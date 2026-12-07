// 코스트코 코리아 사이트의 할인 상품('스페셜 할인' + 전체 상품 중 할인 중인 것)과 고척점 정보를 받아 data.json으로 저장합니다.
// 실행: node scripts/fetch.mjs   (Node.js 20 이상, 의존성 없음)
import { readFile, writeFile } from 'node:fs/promises';

const BASE = 'https://www.costco.co.kr';
const API = `${BASE}/rest/v2/korea`;
const STORE = 'Gocheok';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  'Accept': 'application/json',
  'Accept-Language': 'ko-KR,ko;q=0.9',
};

// URL 첫 경로 → 카테고리 이름
const CATS = {
  Foods: '식품',
  HealthSupplement: '건강·영양제',
  'BeautyHouseholdPersonal-Care':'뷰티·생활용품',
  HomeKitchen: '주방·생활',
  FurnitureBeddingHome: '가구·침구',
  Appliances: '가전',
  ElectronicsComputers: '디지털·컴퓨터',
  ClothingBagsAccessories: '의류·잡화',
  BabyKidsToysPets: '유아·완구·반려',
  SportsFitnessCamping: '스포츠·캠핑',
  PatioLawnGarden: '원예·정원',
  HardwareAutomotive: '공구·자동차',
  'StationeryOffice-Supplies': '문구·사무',
  JewelryWatchesAccessories: '주얼리·시계',
  'Gift-Cards-Tickets': '상품권',
  'Gift-Set': '선물세트',
  'Gift-Set-Special': '선물세트',
  GrillsAccessories: '스포츠·캠핑',
  // 전체 상품에서 주로 보이는 경로
  TiresAutomotive: '타이어', Michelin: '타이어', Hankook: '타이어', 'Kumho-Tire': '타이어', Kumho: '타이어',
  Food: '식품',
  Batteries: '공구·자동차',
  HouseholdCleaning: '뷰티·생활용품',
  'BeautyPersonal-Care': '뷰티·생활용품',
  'Pet-Supplies': '유아·완구·반려',
};

// 사업자용 대량 묶음(예: '박서 3매 X 448개', 수백만 원)은 매장 쇼핑과 무관하므로 제외
const isBulkBusiness = p => (p.price?.value ?? 0) >= 2_000_000 && /x\s*-?\s*\d{2,}\s*(개|병|박스|pk|ea|ct)?/i.test(`${p.name} ${p.englishName || ''}`);

async function getJson(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url} 실패: ${e.message}`);
      await new Promise(r => setTimeout(r, 2000 * i));
    }
  }
}

// UTC ISO → 한국 날짜 'YYYY-MM-DD'
const kstDate = iso => iso ? new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().slice(0, 10) : null;
const TODAY = kstDate(new Date().toISOString());

// 검색 결과를 모든 페이지에 걸쳐 받기 (첫 페이지로 전체 페이지 수를 알고 나머지는 4개씩 병렬로)
async function fetchAllPages(params) {
  const url = page => `${API}/products/search?${params}&pageSize=100&currentPage=${page}&lang=ko&curr=KRW&fields=FULL`;
  const first = await getJson(url(0));
  const total = first.pagination?.totalPages ?? 0;
  const all = [...(first.products || [])];
  for (let page = 1; page < total; page += 4) {
    const batch = await Promise.all([0, 1, 2, 3].filter(i => page + i < total).map(i => getJson(url(page + i))));
    for (const d of batch) all.push(...(d.products || []));
  }
  return all;
}

// '스페셜 할인' 목록만으로는 빠지는 할인이 많아서(2026-12 확인: 약 480개, 대부분 온라인 구매 불가 상품)
// 사이트 전체 상품도 훑어서 할인 중인 것을 함께 모은다.
async function fetchProducts() {
  const [special, catalog] = await Promise.all([
    fetchAllPages('category=SpecialPriceOffers'),
    fetchAllPages('query='),
  ]);
  console.log(`스페셜 할인 ${special.length}개, 전체 상품 ${catalog.length}개 확인`);
  return { products: [...special, ...catalog], catalog };
}

// 전체 상품 검색용 catalog.json. 용량을 줄이려고 배열로 저장한다:
// [코드, 이름, 영문 이름, 가격, 카테고리, 표시(1=온라인 구매 불가, 2=온라인 전용), 이미지 경로, 상품 경로]
function toCatalogRow(p) {
  const price = p.price?.value ?? p.basePrice?.value ?? null;
  if (!p.code || !p.name || !p.url) return null;
  const decals = (p.decalData || []).map(d => d.value?.url || '');
  const flags = (p.purchasable === false ? 1 : 0) | (decals.some(u => /OnlineOnly/i.test(u)) ? 2 : 0);
  const img = (p.images || []).find(i => i.format === 'product') || (p.images || [])[0];
  const top = p.url.split('/').find(seg => CATS[seg]) || '';
  return [p.code, p.name, p.englishName || '', price, CATS[top] || '기타', flags, img ? img.url : '', p.url];
}

function toItem(p) {
  const decals = (p.decalData || []).map(d => d.value?.url || '');
  const onlineOnly = decals.some(u => /OnlineOnly/i.test(u));
  const base = p.basePrice?.value ?? null;
  const price = p.price?.value ?? null;
  const off = p.couponDiscount?.discountValue ?? p.discountPrice?.value ?? (base && price ? base - price : null);
  if (onlineOnly || !price || !off || off <= 0 || isBulkBusiness(p)) return null;
  const end = kstDate(p.couponDiscount?.discountEndDate || p.discountEndDate);
  if (end && end < TODAY) return null;
  const img = (p.images || []).find(i => i.format === 'product') || (p.images || [])[0];
  const top = (p.url || '').split('/').find(seg => CATS[seg]) || '';
  return {
    code: p.code,
    name: p.name,
    en: p.englishName || '',
    price,
    base: base ?? price + off,
    off,
    pct: Math.round((off / (base ?? price + off)) * 100),
    start: kstDate(p.couponDiscount?.discountStartDate || p.discountStartDate),
    end,
    cat: CATS[top] || '기타',
    offline: p.purchasable === false,  // 온라인으로는 살 수 없는 상품
    img: img ? BASE + img.url : '',
    url: BASE + p.url,
    rating: p.numberOfReviews ? { avg: p.averageRating, n: p.numberOfReviews } : null,
  };
}

async function fetchStore() {
  const s = await getJson(`${API}/stores/${STORE}?fields=FULL&lang=ko`);
  const oh = s.openingHours || {};
  const wk = (oh.weekDayOpeningList || []).find(d => !d.closed);
  return {
    name: s.displayName,
    address: s.address?.formattedAddress || '',
    phone: s.address?.phone || '',
    hours: wk ? `${wk.openingTime.formattedHour} - ${wk.closingTime.formattedHour}` : '',
    notice: oh.name || '',
    closedDays: (oh.specialDayOpeningList || []).filter(d => d.closed).map(d => kstDate(d.date)),
  };
}

// 사이트의 '신상품' 목록. 들어온 날짜 정보가 없어서, 처음 본 날(firstSeen)을 직접 기록해 둔다.
function toNewItem(p, firstSeen) {
  const decals = (p.decalData || []).map(d => d.value?.url || '');
  const price = p.price?.value ?? null;
  if (decals.some(u => /OnlineOnly/i.test(u)) || !price || isBulkBusiness(p)) return null;
  const img = (p.images || []).find(i => i.format === 'product') || (p.images || [])[0];
  const top = (p.url || '').split('/').find(seg => CATS[seg]) || '';
  return {
    code: p.code,
    name: p.name,
    en: p.englishName || '',
    price,
    cat: CATS[top] || '기타',
    offline: p.purchasable === false,
    img: img ? BASE + img.url : '',
    url: BASE + p.url,
    firstSeen: firstSeen[p.code] || TODAY,
  };
}

const DATA = new URL('../data.json', import.meta.url);
const prev = await readFile(DATA, 'utf8').then(JSON.parse).catch(() => ({}));
const firstSeen = Object.fromEntries((prev.news || []).map(n => [n.code, n.firstSeen]));

const [{ products, catalog }, newProducts, store] = await Promise.all([fetchProducts(), fetchAllPages('category=whatsnew'), fetchStore()]);
const seen = new Set();
const items = products.map(toItem).filter(it => it && !seen.has(it.code) && seen.add(it.code));
items.sort((a, b) => b.off - a.off);
const seenNew = new Set();
const news = newProducts.map(p => toNewItem(p, firstSeen)).filter(it => it && !seenNew.has(it.code) && seenNew.add(it.code));

if (items.length < 20) throw new Error(`상품이 ${items.length}개뿐이라 저장하지 않습니다 (응답 이상 의심).`);

// newsSince: 신상품 기록을 시작한 날. 이날 이미 있던 상품은 '새로 들어옴'으로 표시하지 않는다.
const out = { updated: new Date().toISOString(), store, total: products.length, items, news, newsSince: prev.newsSince || TODAY };
await writeFile(DATA, JSON.stringify(out));
console.log(`할인 상품 ${items.length}개 저장 (온라인 구매 불가 ${items.filter(i => i.offline).length}개 포함, 온라인 전용·종료된 할인 제외)`);
console.log(`신상품 ${news.length}개 저장 (오늘 처음 본 것 ${news.filter(n => n.firstSeen === TODAY).length}개)`);

// 전체 상품 목록: 응답이 이상하게 적으면(1,000개 미만) 기존 파일을 그대로 둔다
const seenCat = new Set();
const rows = catalog.map(toCatalogRow).filter(r => r && !seenCat.has(r[0]) && seenCat.add(r[0]));
if (rows.length >= 1000) {
  await writeFile(new URL('../catalog.json', import.meta.url), JSON.stringify({ updated: out.updated, base: BASE, rows }));
  console.log(`전체 상품 ${rows.length}개 저장`);
} else {
  console.log(`전체 상품이 ${rows.length}개뿐이라 catalog.json은 이전 것을 유지합니다.`);
}
