use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use reqwest::Client;
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Manager;

// ============================================================
// CONFIGURATION
// ============================================================

const PAGE_SIZE: usize = 10;

#[derive(Debug, Clone, Copy)]
enum GeocodingProvider {
    Photon,
    Nominatim,
}

const GEOCODING_PROVIDER: GeocodingProvider = GeocodingProvider::Nominatim;

// ============================================================
// DATA STRUCTURES
// ============================================================

#[derive(Debug, Serialize, Clone)]
pub struct Listing {
    pub id: String,
    pub url: String,
    pub title: String,
    pub image: Option<String>,
    pub auction_date: Option<String>,
    pub value: Option<String>,
    pub price: Option<u64>,
    pub viewing_date: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub geocode_address: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
pub struct RawListing {
    pub id: String,
    pub url: String,
    pub title: String,
    pub image: Option<String>,
    pub auction_date: Option<String>,
    pub value: Option<String>,
    pub viewing_date: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ListingPage {
    pub listings: Vec<Listing>,
    pub page: usize,
    pub has_next: bool,
}

#[derive(Debug, Serialize)]
struct GeocodedCoordinates {
    lat: f64,
    lon: f64,
}

#[derive(Debug, Serialize)]
struct LocationSuggestion {
    label: String,
    lat: f64,
    lon: f64,
}

// ============================================================
// PRICE EXTRACTION
// ============================================================

fn extract_price(value: &Option<String>) -> Option<u64> {
    let value = value.as_ref()?;

    let digits: String = value
        .chars()
        .filter(|character| character.is_ascii_digit())
        .collect();

    digits.parse::<u64>().ok()
}

// ============================================================
// GEOCODING CACHE
// ============================================================

#[derive(Debug, Serialize, Deserialize, Clone)]
struct CachedCoordinates {
    address: String,
    lat: f64,
    lon: f64,
}

type GeocodeCache = HashMap<String, CachedCoordinates>;

fn normalize_address(address: &str) -> String {
    address
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn get_cache_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not find app data directory: {}", e))?;

    fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Could not create app data directory: {}", e))?;

    Ok(app_data_dir.join("geocode_cache.json"))
}

fn load_geocode_cache(path: &PathBuf) -> GeocodeCache {
    if !path.exists() {
        println!("GEOCODING CACHE: No existing cache found");
        return HashMap::new();
    }

    let contents = match fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(e) => {
            println!("GEOCODING CACHE READ ERROR: {}", e);
            return HashMap::new();
        }
    };

    match serde_json::from_str::<GeocodeCache>(&contents) {
        Ok(cache) => {
            println!("GEOCODING CACHE: Loaded {} addresses", cache.len());
            cache
        }
        Err(e) => {
            println!("GEOCODING CACHE JSON ERROR: {}", e);
            HashMap::new()
        }
    }
}

fn save_geocode_cache(
    path: &PathBuf,
    cache: &GeocodeCache,
) -> Result<(), String> {
    let json = serde_json::to_string_pretty(cache)
        .map_err(|e| format!("Could not serialize geocoding cache: {}", e))?;

    fs::write(path, json)
        .map_err(|e| format!("Could not save geocoding cache: {}", e))?;

    println!("GEOCODING CACHE: Saved {} addresses", cache.len());

    Ok(())
}

// ============================================================
// ADDRESS EXTRACTION
// ============================================================

fn extract_geocode_address(title: &str) -> Option<String> {
    let address_parts: Vec<&str> = title
        .split(',')
        .map(str::trim)
        .collect();

    let address = if address_parts.len() >= 3 {
        let street = address_parts[address_parts.len() - 2];
        let city = address_parts[address_parts.len() - 1];

        format!("{}, {}, Sweden", street, city)
    } else {
        format!("{}, Sweden", title)
    };

    if address.to_lowercase().contains("adress saknas") {
        return None;
    }

    Some(address)
}

fn extract_fallback_location(address: &str) -> Option<String> {
    let parts: Vec<&str> = address
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .filter(|part| !part.eq_ignore_ascii_case("Sweden"))
        .collect();

    let fallback = parts.last()?.trim();

    if fallback.is_empty() {
        return None;
    }

    if normalize_address(fallback) == normalize_address(address) {
        return None;
    }

    Some(fallback.to_string())
}

// ============================================================
// CONVERT RAW LISTING
// ============================================================

fn build_listing(
    raw: RawListing,
    geocode_cache: &GeocodeCache,
) -> Listing {
    let geocode_address = extract_geocode_address(&raw.title);

    let cached = geocode_address
        .as_ref()
        .and_then(|address| {
            geocode_cache.get(&normalize_address(address))
        });

    let (lat, lon) = match cached {
        Some(coords) => {
            println!(
                "GEOCODING CACHE HIT: {} -> {}, {}",
                coords.address,
                coords.lat,
                coords.lon
            );

            (Some(coords.lat), Some(coords.lon))
        }
        None => {
            if let Some(address) = &geocode_address {
                println!("GEOCODING CACHE MISS: {}", address);
            } else {
                println!("No address available for {}", raw.title);
            }

            (None, None)
        }
    };

    let price = extract_price(&raw.value);

    Listing {
        id: raw.id,
        url: raw.url,
        title: raw.title,
        image: raw.image,
        auction_date: raw.auction_date,
        value: raw.value,
        price,
        viewing_date: raw.viewing_date,
        lat,
        lon,
        geocode_address,
    }
}

// ============================================================
// PHOTON RESPONSE STRUCTURES
// ============================================================

#[derive(Debug, Deserialize)]
struct PhotonResponse {
    #[serde(default)]
    features: Vec<PhotonFeature>,
}

#[derive(Debug, Deserialize)]
struct PhotonFeature {
    geometry: PhotonGeometry,
    #[serde(default)]
    properties: Value,
}

#[derive(Debug, Deserialize)]
struct PhotonGeometry {
    coordinates: Vec<f64>,
}

// ============================================================
// NOMINATIM RESPONSE STRUCTURES
// ============================================================

#[derive(Debug, Deserialize)]
struct NominatimResult {
    lat: String,
    lon: String,
}

// ============================================================
// OPEN-METEO AUTOCOMPLETE RESPONSE STRUCTURES
// ============================================================

#[derive(Debug, Deserialize)]
struct OpenMeteoResponse {
    results: Option<Vec<OpenMeteoLocation>>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoLocation {
    name: String,
    latitude: f64,
    longitude: f64,
    country: Option<String>,
    admin1: Option<String>,
    admin2: Option<String>,
}

// ============================================================
// GEOCODING
// ============================================================

pub async fn geocode(address: &str) -> Option<(f64, f64)> {
    match GEOCODING_PROVIDER {
        GeocodingProvider::Photon => geocode_photon(address).await,
        GeocodingProvider::Nominatim => geocode_nominatim(address).await,
    }
}

// ============================================================
// PHOTON
// ============================================================

async fn geocode_photon(address: &str) -> Option<(f64, f64)> {
    println!("PHOTON QUERY: {}", address);

    let client = match Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("KronofogdenApp/1.0")
        .build()
    {
        Ok(client) => client,
        Err(e) => {
            println!("PHOTON CLIENT ERROR: {:#}", e);
            return None;
        }
    };

    let response = client
        .get("https://photon.komoot.io/api/")
        .query(&[
            ("q", address),
            ("lang", "en"),
            ("limit", "1"),
        ])
        .send()
        .await;

    let response = match response {
        Ok(response) => response,
        Err(e) => {
            println!("PHOTON CONNECTION ERROR: {:#}", e);
            return None;
        }
    };

    println!("PHOTON HTTP STATUS: {}", response.status());

    let status = response.status();

    let body = match response.text().await {
        Ok(body) => body,
        Err(e) => {
            println!("PHOTON RESPONSE ERROR: {:#}", e);
            return None;
        }
    };

    if !status.is_success() {
        println!("PHOTON HTTP ERROR: {}", body);
        return None;
    }

    let result: PhotonResponse = match serde_json::from_str(&body) {
        Ok(result) => result,
        Err(e) => {
            println!("PHOTON JSON ERROR: {:#}", e);
            println!("Response body: {}", body);
            return None;
        }
    };

    let first = match result.features.first() {
        Some(feature) => feature,
        None => {
            println!("PHOTON: No results found for {}", address);
            return None;
        }
    };

    let coords = &first.geometry.coordinates;

    if coords.len() < 2 {
        println!("PHOTON: Invalid coordinates");
        return None;
    }

    let lon = coords[0];
    let lat = coords[1];

    println!("PHOTON RESULT: lat={}, lon={}", lat, lon);

    Some((lat, lon))
}

// ============================================================
// OPEN-METEO LOCATION AUTOCOMPLETE
// ============================================================

#[tauri::command]
async fn search_locations(
    query: String,
) -> Result<Vec<LocationSuggestion>, String> {
    let query = query.trim();

    if query.len() < 2 {
        return Ok(Vec::new());
    }

    println!("OPEN-METEO LOCATION QUERY: {}", query);

    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("KronofogdenProperties/1.0")
        .build()
        .map_err(|e| format!("Could not create Open-Meteo client: {}", e))?;

    let response = client
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query(&[
            ("name", query),
            ("count", "8"),
            ("language", "sv"),
            ("format", "json"),
            ("countryCode", "SE"),
        ])
        .send()
        .await
        .map_err(|e| format!("Open-Meteo request failed: {}", e))?;

    println!("OPEN-METEO HTTP STATUS: {}", response.status());

    let response = response
        .error_for_status()
        .map_err(|e| format!("Open-Meteo returned an error: {}", e))?;

    let result: OpenMeteoResponse = response
        .json()
        .await
        .map_err(|e| format!("Could not parse Open-Meteo response: {}", e))?;

    let mut suggestions = Vec::new();
    let mut seen_labels = HashSet::new();

    for location in result.results.unwrap_or_default() {
        if !location.latitude.is_finite()
            || !location.longitude.is_finite()
            || !(-90.0..=90.0).contains(&location.latitude)
            || !(-180.0..=180.0).contains(&location.longitude)
        {
            continue;
        }

        let mut parts = vec![location.name];

        for part in [
            location.admin2,
            location.admin1,
            location.country,
        ]
        .into_iter()
        .flatten()
        {
            let part = part.trim();

            if !part.is_empty()
                && !parts
                    .iter()
                    .any(|existing| existing.eq_ignore_ascii_case(part))
            {
                parts.push(part.to_string());
            }
        }

        let label = parts.join(", ");

        if seen_labels.insert(label.to_lowercase()) {
            suggestions.push(LocationSuggestion {
                label,
                lat: location.latitude,
                lon: location.longitude,
            });
        }
    }

    println!(
        "OPEN-METEO LOCATION AUTOCOMPLETE: {} suggestions",
        suggestions.len()
    );

    Ok(suggestions)
}

// ============================================================
// NOMINATIM
// ============================================================

async fn geocode_nominatim(address: &str) -> Option<(f64, f64)> {
    println!("NOMINATIM QUERY: {}", address);

    let client = match Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("KronofogdenProperties/1.0")
        .build()
    {
        Ok(client) => client,
        Err(e) => {
            println!("NOMINATIM CLIENT ERROR: {:#}", e);
            return None;
        }
    };

    let response = client
        .get("https://nominatim.openstreetmap.org/search")
        .query(&[
            ("q", address),
            ("format", "jsonv2"),
            ("limit", "1"),
        ])
        .send()
        .await;

    let response = match response {
        Ok(response) => response,
        Err(e) => {
            println!("NOMINATIM CONNECTION ERROR: {:#}", e);
            return None;
        }
    };

    println!("NOMINATIM HTTP STATUS: {}", response.status());

    let status = response.status();

    let body = match response.text().await {
        Ok(body) => body,
        Err(e) => {
            println!("NOMINATIM RESPONSE ERROR: {:#}", e);
            return None;
        }
    };

    if !status.is_success() {
        println!("NOMINATIM HTTP ERROR: {}", body);
        return None;
    }

    let results: Vec<NominatimResult> = match serde_json::from_str(&body) {
        Ok(results) => results,
        Err(e) => {
            println!("NOMINATIM JSON ERROR: {:#}", e);
            println!("Response body: {}", body);
            return None;
        }
    };

    let first = match results.first() {
        Some(result) => result,
        None => {
            println!("NOMINATIM: No results found for {}", address);
            return None;
        }
    };

    let lat = match first.lat.parse::<f64>() {
        Ok(lat) => lat,
        Err(e) => {
            println!("NOMINATIM LATITUDE ERROR: {}", e);
            return None;
        }
    };

    let lon = match first.lon.parse::<f64>() {
        Ok(lon) => lon,
        Err(e) => {
            println!("NOMINATIM LONGITUDE ERROR: {}", e);
            return None;
        }
    };

    println!("NOMINATIM RESULT: lat={}, lon={}", lat, lon);

    Some((lat, lon))
}

// ============================================================
// FETCH KRONOFOGDEN LISTINGS
// ============================================================

pub async fn fetch_listings(
    start_at_hit: usize,
) -> Result<Vec<RawListing>, Box<dyn std::error::Error>> {
    let url = format!(
        "https://auktionstorget.kronofogden.se/Sokfastigheterbostadsratter.html?query=*&startAtHit={}",
        start_at_hit
    );

    println!("Fetching: {}", url);

    let client = Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .user_agent(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
        )
        .http1_only()
        .build()?;

    let response = client
        .get(&url)
        .header(
            "Accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .header("Accept-Language", "sv-SE,sv;q=0.9,en;q=0.8")
        .header(
            "Referer",
            "https://auktionstorget.kronofogden.se/",
        )
        .send()
        .await?;

    println!("KRONOFOGDEN HTTP STATUS: {}", response.status());

    let html = response
        .error_for_status()?
        .text()
        .await?;

    println!("Received {} bytes of HTML", html.len());

    let document = Html::parse_document(&html);

    let li_selector = Selector::parse("li.standardbakgrund")?;
    let title_selector = Selector::parse("a.h3rubrik")?;
    let img_selector = Selector::parse("img")?;
    let p_selector = Selector::parse("p")?;

    let mut listings = Vec::new();

    for li in document.select(&li_selector) {
        let title_el = li.select(&title_selector).next();

        let (url, title, id) = if let Some(a) = title_el {
            let href = a.value().attr("href").unwrap_or("");

            if href.is_empty() {
                continue;
            }

            let title = a
                .text()
                .collect::<Vec<_>>()
                .join(" ")
                .trim()
                .to_string();

            let id = href
                .trim_start_matches('/')
                .trim_end_matches(".html")
                .to_string();

            let url = format!(
                "https://auktionstorget.kronofogden.se{}",
                href
            );

            (url, title, id)
        } else {
            continue;
        };

        let image = li
            .select(&img_selector)
            .next()
            .and_then(|img| img.value().attr("src"))
            .map(|s| {
                if s.starts_with("http") {
                    s.to_string()
                } else {
                    format!("https://auktionstorget.kronofogden.se{}", s)
                }
            });

        let mut auction_date = None;
        let mut value = None;
        let mut viewing_date = None;

        for p in li.select(&p_selector) {
            let text = p
                .text()
                .collect::<Vec<_>>()
                .join(" ")
                .trim()
                .to_string();

            if text.starts_with("Auktion") {
                auction_date = Some(text);
            } else if text.starts_with("Uppskattat värde") {
                value = Some(text);
            } else if text.starts_with("Visning") {
                viewing_date = Some(text);
            }
        }

        listings.push(RawListing {
            id,
            url,
            title,
            image,
            auction_date,
            value,
            viewing_date,
        });
    }

    println!("Parsed {} listings", listings.len());

    Ok(listings)
}

// ============================================================
// DEDUPLICATE LISTINGS
// ============================================================

fn deduplicate_listings(listings: Vec<Listing>) -> Vec<Listing> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();

    for listing in listings {
        if seen.insert(listing.id.clone()) {
            result.push(listing);
        }
    }

    result
}

// ============================================================
// FETCH ALL LISTINGS
// ============================================================

#[tauri::command]
async fn fetch_all_listings(
    app: tauri::AppHandle,
) -> Result<Vec<Listing>, String> {
    println!("============================================");
    println!("FETCHING ALL KRONOFOGDEN LISTINGS");
    println!("============================================");

    let cache_path = get_cache_path(&app)?;
    let geocode_cache = load_geocode_cache(&cache_path);

    let mut all_listings = Vec::new();
    let mut start_at_hit = 1;
    let mut page = 1;

    loop {
        println!(
            "Fetching catalogue page {} (startAtHit={})",
            page,
            start_at_hit
        );

        let raw_listings = fetch_listings(start_at_hit)
            .await
            .map_err(|e| {
                println!("KRONOFOGDEN FETCH ERROR: {:#}", e);
                e.to_string()
            })?;

        let count = raw_listings.len();

        println!(
            "Catalogue page {} returned {} listings",
            page,
            count
        );

        for raw in raw_listings {
            all_listings.push(build_listing(raw, &geocode_cache));
        }

        if count < PAGE_SIZE {
            break;
        }

        start_at_hit += PAGE_SIZE;
        page += 1;
    }

    let result = deduplicate_listings(all_listings);

    println!("============================================");
    println!("CATALOGUE DOWNLOAD COMPLETE");
    println!("Total unique listings: {}", result.len());
    println!("============================================");

    Ok(result)
}

// ============================================================
// FETCH A SINGLE PAGE
// ============================================================

#[tauri::command]
async fn fetch_listings_page(
    app: tauri::AppHandle,
    page: usize,
) -> Result<ListingPage, String> {
    let page = page.max(1);
    let start_at_hit = ((page - 1) * PAGE_SIZE) + 1;

    println!("Fetching listing page {}", page);
    println!("startAtHit = {}", start_at_hit);

    let cache_path = get_cache_path(&app)?;
    let geocode_cache = load_geocode_cache(&cache_path);

    let raw_listings = fetch_listings(start_at_hit)
        .await
        .map_err(|e| {
            println!("KRONOFOGDEN FETCH ERROR: {:#}", e);
            e.to_string()
        })?;

    let has_next = raw_listings.len() == PAGE_SIZE;

    let listings = raw_listings
        .into_iter()
        .map(|raw| build_listing(raw, &geocode_cache))
        .collect();

    let result = deduplicate_listings(listings);

    println!(
        "Returning page {} with {} listings. Has next: {}",
        page,
        result.len(),
        has_next
    );

    Ok(ListingPage {
        listings: result,
        page,
        has_next,
    })
}

// ============================================================
// GEOCODE ONE LISTING
// ============================================================

#[tauri::command]
async fn geocode_listing(
    app: tauri::AppHandle,
    address: String,
) -> Result<Option<GeocodedCoordinates>, String> {
    println!("GEOCODE LISTING: {}", address);

    let cache_path = get_cache_path(&app)?;
    let mut cache = load_geocode_cache(&cache_path);
    let cache_key = normalize_address(&address);

    if let Some(cached) = cache.get(&cache_key) {
        println!(
            "GEOCODING CACHE HIT: {} -> {}, {}",
            address,
            cached.lat,
            cached.lon
        );

        return Ok(Some(GeocodedCoordinates {
            lat: cached.lat,
            lon: cached.lon,
        }));
    }

    println!("GEOCODING PRIMARY ATTEMPT: {}", address);

    let mut coordinates = geocode(&address).await;

    if coordinates.is_none() {
        if let Some(fallback_address) = extract_fallback_location(&address) {
            println!("GEOCODING PRIMARY FAILED: {}", address);
            println!("GEOCODING FALLBACK ATTEMPT: {}", fallback_address);

            if matches!(GEOCODING_PROVIDER, GeocodingProvider::Nominatim) {
                tokio::time::sleep(Duration::from_millis(1100)).await;
            }

            coordinates = geocode(&fallback_address).await;
        } else {
            println!(
                "GEOCODING: No valid fallback address for {}",
                address
            );
        }
    }

    let (lat, lon) = match coordinates {
        Some(coords) => coords,
        None => {
            println!(
                "GEOCODING FAILED: Both attempts failed for {}",
                address
            );

            return Ok(None);
        }
    };

    cache.insert(
        cache_key,
        CachedCoordinates {
            address: address.clone(),
            lat,
            lon,
        },
    );

    save_geocode_cache(&cache_path, &cache)?;

    println!(
        "GEOCODING SAVED: {} -> {}, {}",
        address,
        lat,
        lon
    );

    Ok(Some(GeocodedCoordinates { lat, lon }))
}

// ============================================================
// GREET
// ============================================================

#[tauri::command]
fn greet() -> String {
    let now = SystemTime::now();

    let epoch_ms = now
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();

    format!(
        "Hello world from Rust! Current epoch: {epoch_ms}"
    )
}

// ============================================================
// TAURI ENTRY POINT
// ============================================================

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(
            tauri::generate_handler![
                greet,
                fetch_listings_page,
                fetch_all_listings,
                geocode_listing,
                search_locations
            ]
        )
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
