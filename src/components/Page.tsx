import { useEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import MapView from "./MapView";

const PAGE_SIZE = 10;

type Listing = {
  id: string;
  url: string;
  title: string;
  image?: string;
  auction_date?: string;
  value?: string;
  price?: number | null;
  viewing_date?: string;
  lat?: number | null;
  lon?: number | null;
  geocode_address?: string | null;
};

type ListingPage = {
  listings: Listing[];
  page: number;
  has_next: boolean;
};

type Coordinates = {
  lat: number;
  lon: number;
};

type LocationSuggestion = {
  label: string;
  lat: number;
  lon: number;
};

type SelectedLocation = LocationSuggestion;

const DEFAULT_LOCATION: SelectedLocation = {
  label: "Stockholm",
  lat: 59.3293,
  lon: 18.0686,
};

const LOCATION_STORAGE_KEY = "kronofogden-distance-location";

function loadSavedLocation(): SelectedLocation {
  try {
    const saved = localStorage.getItem(LOCATION_STORAGE_KEY);

    if (saved) {
      const parsed = JSON.parse(saved) as SelectedLocation;

      if (
        typeof parsed.label === "string" &&
        Number.isFinite(parsed.lat) &&
        Number.isFinite(parsed.lon)
      ) {
        return parsed;
      }
    }
  } catch (error) {
    console.warn("Could not load saved distance location:", error);
  }

  return DEFAULT_LOCATION;
}

type SortOrder =
  | "default"
  | "price-asc"
  | "price-desc"
  | "distance-asc"
  | "distance-desc";

// Keep rate limiting across page changes and geocoding operations.
let lastGeocodeRequest = 0;

async function geocodeWithRateLimit(
  address: string
): Promise<Coordinates | null> {
  const minimumInterval = 1100;

  const elapsed = Date.now() - lastGeocodeRequest;
  const remaining = minimumInterval - elapsed;

  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }

  lastGeocodeRequest = Date.now();

  return invoke<Coordinates | null>("geocode_listing", {
    address,
  });
}

// Haversine distance between two geographic coordinates.
// Returns distance in kilometres.
function distanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const earthRadius = 6371;

  const toRadians = (degrees: number) =>
    (degrees * Math.PI) / 180;

  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) ** 2;

  const c = 2 * Math.atan2(
    Math.sqrt(a),
    Math.sqrt(1 - a)
  );

  return earthRadius * c;
}

const inputClass =
  "w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 hover:border-slate-300 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 disabled:cursor-wait disabled:bg-slate-50 disabled:text-slate-400";

const labelClass =
  "mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500";

const buttonClass =
  "inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40";

export default function Page() {
  const [listings, setListings] = useState<Listing[]>([]);

  const [loading, setLoading] = useState(true);
  const [catalogueLoading, setCatalogueLoading] = useState(true);

  const [error, setError] = useState<string | null>(null);
  const [catalogueError, setCatalogueError] = useState<string | null>(null);

  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");

  const [sortOrder, setSortOrder] =
    useState<SortOrder>("default");

  const [page, setPage] = useState(1);
  const paginationStartRef = useRef<HTMLDivElement>(null);
  const shouldScrollToPagination = useRef(false);

  // Location search. Always keep a valid reference location selected.
  const [selectedLocation, setSelectedLocation] =
    useState<SelectedLocation>(() => loadSavedLocation());
  const [locationQuery, setLocationQuery] = useState(
    () => loadSavedLocation().label
  );
  const [suggestions, setSuggestions] = useState<LocationSuggestion[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);

  // Visible-page geocoding.
  // Full-catalogue geocoding for distance sorting.
  const [distanceGeocoding, setDistanceGeocoding] = useState(false);
  const [distanceGeocodedCount, setDistanceGeocodedCount] = useState(0);
  const [distanceGeocodingTotal, setDistanceGeocodingTotal] = useState(0);

  const geocodeRequestId = useRef(0);
  const distanceGeocodeRequestId = useRef(0);

  const listingsRef = useRef<Listing[]>([]);
  listingsRef.current = listings;

  // ============================================================
  // LOAD LISTINGS
  // ============================================================

  useEffect(() => {
    let cancelled = false;

    async function loadListings() {
      setLoading(true);
      setCatalogueLoading(true);
      setError(null);
      setCatalogueError(null);

      try {
        console.log("Loading first page...");

        const firstPage = await invoke<ListingPage>(
          "fetch_listings_page",
          {
            page: 1,
          }
        );

        if (cancelled) return;

        setListings(firstPage.listings);
        setPage(1);
        setLoading(false);

        console.log(
          `First page loaded: ${firstPage.listings.length} listings`
        );

        // Download the complete catalogue in the background.
        console.log("Downloading complete catalogue...");

        try {
          const allListings = await invoke<Listing[]>(
            "fetch_all_listings"
          );

          if (cancelled) return;

          setListings(allListings);

          console.log(
            `Complete catalogue loaded: ${allListings.length} listings`
          );
        } catch (err) {
          console.error(
            "Failed to download complete catalogue:",
            err
          );

          if (!cancelled) {
            setCatalogueError(String(err));
          }
        }
      } catch (err) {
        console.error("Failed to load first page:", err);

        if (!cancelled) {
          setError(String(err));
          setLoading(false);
        }
      } finally {
        if (!cancelled) {
          setCatalogueLoading(false);
        }
      }
    }

    loadListings();

    return () => {
      cancelled = true;
    };
  }, []);

  // ============================================================
  // LOCATION AUTOCOMPLETE
  // ============================================================

  useEffect(() => {
    let cancelled = false;

    if (
      locationQuery.trim().length < 2 ||
      locationQuery === selectedLocation?.label
    ) {
      setSuggestions([]);
      setSuggestionsLoading(false);

      return;
    }

    // Debounce requests while the user is typing.
    const timeout = setTimeout(async () => {
      try {
        setSuggestionsLoading(true);

        const result = await invoke<LocationSuggestion[]>(
          "search_locations",
          {
            query: locationQuery.trim(),
          }
        );

        if (!cancelled) {
          setSuggestions(result);
          setShowSuggestions(true);
        }
      } catch (err) {
        console.error("Location search failed:", err);

        if (!cancelled) {
          setSuggestions([]);
        }
      } finally {
        if (!cancelled) {
          setSuggestionsLoading(false);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [locationQuery, selectedLocation]);

  useEffect(() => {
    try {
      localStorage.setItem(
        LOCATION_STORAGE_KEY,
        JSON.stringify(selectedLocation)
      );
    } catch (error) {
      console.warn("Could not save distance location:", error);
    }
  }, [selectedLocation]);

  function selectLocation(location: LocationSuggestion) {
    setSelectedLocation(location);
    setLocationQuery(location.label);
    setSuggestions([]);
    setShowSuggestions(false);
    setPage(1);

    console.log("Selected location:", location);
  }

  function clearLocation() {
    // Keep a valid reference location even when filters are cleared.
    setSelectedLocation(DEFAULT_LOCATION);
    setLocationQuery(DEFAULT_LOCATION.label);
    setSuggestions([]);
    setShowSuggestions(false);
  }

  // ============================================================
  // PRICE FILTERING
  // ============================================================

  const minimum =
    minPrice.trim() !== "" ? Number(minPrice) : null;

  const maximum =
    maxPrice.trim() !== "" ? Number(maxPrice) : null;

  const highestListingPrice = listings.reduce(
    (highest, item) => Math.max(highest, item.price ?? 0),
    0
  );
  // Keep the slider scale fixed while either handle is dragged.
  // Including the selected maximum here would make the scale move under
  // the user's finger as the maximum value changes.
  const priceSliderMax = Math.max(
    1_000_000,
    Math.ceil((highestListingPrice + 1) / 1_000_000) * 1_000_000 +
      1_000_000
  );
  const sliderMinValue = Math.min(minimum ?? 0, priceSliderMax);
  const sliderMaxValue = Math.max(
    sliderMinValue,
    Math.min(maximum ?? priceSliderMax, priceSliderMax)
  );

  const filteredListings = listings.filter((item) => {
    if (
      minimum !== null &&
      Number.isFinite(minimum)
    ) {
      if (item.price == null || item.price < minimum) {
        return false;
      }
    }

    if (
      maximum !== null &&
      Number.isFinite(maximum)
    ) {
      if (item.price == null || item.price > maximum) {
        return false;
      }
    }

    return true;
  });

  // ============================================================
  // SORTING
  // ============================================================

  const isDistanceSort =
    sortOrder === "distance-asc" || sortOrder === "distance-desc";

  const sortedListings = [...filteredListings].sort((a, b) => {
    // Price sorting.
    if (
      sortOrder === "price-asc" ||
      sortOrder === "price-desc"
    ) {
      if (a.price == null && b.price == null) return 0;
      if (a.price == null) return 1;
      if (b.price == null) return -1;

      return sortOrder === "price-asc"
        ? a.price - b.price
        : b.price - a.price;
    }

    // Distance sorting.
    if (
      sortOrder === "distance-asc" ||
      sortOrder === "distance-desc"
    ) {
      const distanceA =
        a.lat != null && a.lon != null
          ? distanceKm(
              selectedLocation.lat,
              selectedLocation.lon,
              a.lat,
              a.lon
            )
          : null;

      const distanceB =
        b.lat != null && b.lon != null
          ? distanceKm(
              selectedLocation.lat,
              selectedLocation.lon,
              b.lat,
              b.lon
            )
          : null;

      // Listings without coordinates always go last.
      if (distanceA == null && distanceB == null) return 0;
      if (distanceA == null) return 1;
      if (distanceB == null) return -1;

      return sortOrder === "distance-asc"
        ? distanceA - distanceB
        : distanceB - distanceA;
    }

    return 0;
  });

  // Reset pagination when filters, sorting or location change.
  useEffect(() => {
    setPage(1);
  }, [minPrice, maxPrice, sortOrder, selectedLocation]);

  const totalPages = Math.max(
    1,
    Math.ceil(sortedListings.length / PAGE_SIZE)
  );

  const currentPage = Math.min(page, totalPages);

  const displayedListings = sortedListings.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE
  );

  const visibleListingKey = JSON.stringify(
    displayedListings.map((item) => item.id)
  );

  // Scroll only after a pagination action and after the new page is rendered.
  useEffect(() => {
    if (!shouldScrollToPagination.current) {
      return;
    }

    shouldScrollToPagination.current = false;

    let secondFrame = 0;

    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        paginationStartRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      });
    });

    return () => {
      cancelAnimationFrame(firstFrame);

      if (secondFrame) {
        cancelAnimationFrame(secondFrame);
      }
    };
  }, [page]);

  // ============================================================
  // GEOCODE ALL LISTINGS WHEN DISTANCE SORTING IS ACTIVE
  // ============================================================

  useEffect(() => {
    const currentRequestId =
      ++distanceGeocodeRequestId.current;

    if (
      sortOrder !== "distance-asc" &&
      sortOrder !== "distance-desc"
    ) {
      setDistanceGeocoding(false);

      return () => {
        distanceGeocodeRequestId.current++;
      };
    }

    // Wait until the complete catalogue has been downloaded.
    if (catalogueLoading || !selectedLocation) {
      return () => {
        distanceGeocodeRequestId.current++;
      };
    }

    const missingCoordinates = listingsRef.current.filter(
      (item) =>
        item.geocode_address &&
        (item.lat == null || item.lon == null)
    );

    setDistanceGeocodedCount(0);
    setDistanceGeocodingTotal(missingCoordinates.length);

    if (missingCoordinates.length === 0) {
      setDistanceGeocoding(false);

      return () => {
        distanceGeocodeRequestId.current++;
      };
    }

    setDistanceGeocoding(true);

    async function geocodeAllListings() {
      console.log(
        `Distance sorting: geocoding ${missingCoordinates.length} listings`
      );

      for (let i = 0; i < missingCoordinates.length; i++) {
        if (
          currentRequestId !== distanceGeocodeRequestId.current
        ) {
          return;
        }

        const item = missingCoordinates[i];

        try {
          console.log(
            `Distance geocoding ${i + 1}/${missingCoordinates.length}:`,
            item.geocode_address
          );

          const coordinates = await geocodeWithRateLimit(
            item.geocode_address!
          );

          if (
            currentRequestId !== distanceGeocodeRequestId.current
          ) {
            return;
          }

          if (coordinates) {
            setListings((current) =>
              current.map((listing) =>
                listing.id === item.id
                  ? {
                      ...listing,
                      lat: coordinates.lat,
                      lon: coordinates.lon,
                    }
                  : listing
              )
            );
          }
        } catch (err) {
          console.error(
            `Failed to geocode ${item.title}:`,
            err
          );
        }

        if (
          currentRequestId !== distanceGeocodeRequestId.current
        ) {
          return;
        }

        setDistanceGeocodedCount(i + 1);
      }

      if (
        currentRequestId === distanceGeocodeRequestId.current
      ) {
        setDistanceGeocoding(false);
        console.log("Distance geocoding complete");
      }
    }

    geocodeAllListings();

    return () => {
      distanceGeocodeRequestId.current++;
    };
  }, [
    sortOrder,
    selectedLocation?.lat,
    selectedLocation?.lon,
    catalogueLoading,
  ]);

  // ============================================================
  // GEOCODE VISIBLE LISTINGS
  //
  // Used during normal browsing. When distance sorting is active,
  // the full-catalogue geocoding effect handles this instead.
  // ============================================================

  useEffect(() => {
    const currentRequestId = ++geocodeRequestId.current;

    if (
      sortOrder === "distance-asc" ||
      sortOrder === "distance-desc"
    ) {
      return () => {
        geocodeRequestId.current++;
      };
    }

    const visibleIds = new Set<string>(
      JSON.parse(visibleListingKey)
    );

    const missingCoordinates = listingsRef.current.filter(
      (item) =>
        visibleIds.has(item.id) &&
        item.geocode_address &&
        (item.lat == null || item.lon == null)
    );

    if (missingCoordinates.length === 0) {
      return () => {
        geocodeRequestId.current++;
      };
    }

    async function geocodeVisibleListings() {
      for (let i = 0; i < missingCoordinates.length; i++) {
        if (currentRequestId !== geocodeRequestId.current) {
          return;
        }

        const item = missingCoordinates[i];

        try {
          console.log(
            `Geocoding ${i + 1}/${missingCoordinates.length}:`,
            item.geocode_address
          );

          const coordinates = await geocodeWithRateLimit(
            item.geocode_address!
          );

          if (currentRequestId !== geocodeRequestId.current) {
            return;
          }

          if (coordinates) {
            setListings((current) =>
              current.map((listing) =>
                listing.id === item.id
                  ? {
                      ...listing,
                      lat: coordinates.lat,
                      lon: coordinates.lon,
                    }
                  : listing
              )
            );
          }
        } catch (err) {
          console.error(
            `Failed to geocode ${item.title}:`,
            err
          );
        }

        if (currentRequestId !== geocodeRequestId.current) {
          return;
        }

      }

    }

    geocodeVisibleListings();

    return () => {
      geocodeRequestId.current++;
    };
  }, [visibleListingKey, sortOrder]);

  // ============================================================
  // PAGINATION
  // ============================================================

  function goToPreviousPage() {
    if (currentPage > 1) {
      shouldScrollToPagination.current = true;
      setPage(currentPage - 1);
    }
  }

  function goToNextPage() {
    if (currentPage < totalPages) {
      shouldScrollToPagination.current = true;
      setPage(currentPage + 1);
    }
  }

  // ============================================================
  // RENDER
  // ============================================================

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-[1600px] px-5 py-8 sm:px-8 lg:px-10">

        {/* HEADER */}
        <header className="mb-8">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-lg shadow-blue-600/20">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                className="h-6 w-6"
              >
                <path d="M3 10.5 12 3l9 7.5" />
                <path d="M5 9v11h14V9M9 20v-6h6v6" />
              </svg>
            </div>

            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Kronofogden Auktionstorget
              </h1>
            </div>
          </div>
        </header>

        {/* LOADING */}
        {loading && (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <div className="mx-auto mb-3 h-7 w-7 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
            <p className="text-sm font-medium text-slate-600">
              Loading properties...
            </p>
          </div>
        )}

        {/* ERROR */}
        {error && (
          <div className="mb-6 rounded-2xl border border-red-200 bg-red-50 p-5 text-red-700">
            <p className="font-semibold">
              Failed to load listings
            </p>
            <p className="mt-1 text-sm">{error}</p>
          </div>
        )}

        {!loading && !error && (
          <>
            {/* FILTER PANEL */}
            <section className="mb-7 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm sm:p-6">
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Search and filters
                  </h2>
                </div>

                <button
                  onClick={() => {
                    setMinPrice("");
                    setMaxPrice("");
                    setSortOrder("default");
                    clearLocation();
                  }}
                  disabled={
                    catalogueLoading ||
                    (!minPrice &&
                      !maxPrice &&
                      sortOrder === "default" &&
                      !selectedLocation &&
                      !locationQuery)
                  }
                  className={buttonClass}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    className="mr-2 h-4 w-4"
                  >
                    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                    <path d="M3 3v5h5" />
                  </svg>
                  Clear filters
                </button>
              </div>

              <div
                className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${
                  isDistanceSort ? "xl:grid-cols-4" : "xl:grid-cols-3"
                }`}
              >

                {/* PRICE RANGE */}
                <div className="sm:col-span-2 xl:col-span-2">
                  <PriceRangeSlider
                    min={sliderMinValue}
                    max={sliderMaxValue}
                    rangeMax={priceSliderMax}
                    minInputValue={minPrice}
                    maxInputValue={maxPrice}
                    disabled={catalogueLoading}
                    onMinInputChange={setMinPrice}
                    onMaxInputChange={setMaxPrice}
                    onMinChange={(value) =>
                      setMinPrice(value <= 0 ? "" : String(value))
                    }
                    onMaxChange={(value) =>
                      setMaxPrice(
                        value >= priceSliderMax ? "" : String(value)
                      )
                    }
                  />
                </div>

                {/* SORTING */}
                <div>
                  <label htmlFor="sort-order" className={labelClass}>
                    Sort properties
                  </label>

                  <select
                    id="sort-order"
                    value={sortOrder}
                    disabled={catalogueLoading}
                    onChange={(event) =>
                      setSortOrder(event.target.value as SortOrder)
                    }
                    className={inputClass}
                  >
                    <option value="default">Default order</option>
                    <option value="price-asc">Lowest price first</option>
                    <option value="price-desc">Highest price first</option>
                    <option value="distance-asc">
                      Closest first
                    </option>
                    <option value="distance-desc">
                      Furthest first
                    </option>
                  </select>
                </div>

                {/* LOCATION SEARCH */}
                {isDistanceSort && (
                <div
                  className="relative"
                  onBlur={(event) => {
                    if (
                      !event.currentTarget.contains(
                        event.relatedTarget as Node | null
                      )
                    ) {
                      setShowSuggestions(false);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setShowSuggestions(false);
                    }
                  }}
                >
                  <label htmlFor="location-search" className={labelClass}>
                    Distance from
                  </label>

                  <div className="relative">
                    <input
                      id="location-search"
                      type="text"
                      placeholder="Search a town or address..."
                      value={locationQuery}
                      onChange={(event) => {
                        setLocationQuery(event.target.value);
                        setShowSuggestions(true);
                      }}
                      onFocus={() => {
                        if (suggestions.length > 0) {
                          setShowSuggestions(true);
                        }
                      }}
                      className={`${inputClass} pl-10 pr-10`}
                      autoComplete="off"
                    />

                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                    >
                      <circle cx="10.8" cy="10.8" r="6.8" />
                      <path d="m16 16 4.5 4.5" />
                    </svg>

                    {locationQuery && (
                      <button
                        type="button"
                        onClick={clearLocation}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                        title="Clear location"
                      >
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          className="h-4 w-4"
                        >
                          <path d="m6 6 12 12M18 6 6 18" />
                        </svg>
                      </button>
                    )}
                  </div>

                  {/* AUTOCOMPLETE SUGGESTIONS */}
                  {showSuggestions &&
                    locationQuery.trim().length >= 2 &&
                    locationQuery !== selectedLocation?.label && (
                      <div className="absolute left-0 right-0 top-full z-[1000] mt-2 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl shadow-slate-900/10">

                        {suggestionsLoading && (
                          <div className="flex items-center gap-3 px-4 py-4 text-sm text-slate-500">
                            <div className="h-4 w-4 animate-spin rounded-full border-2 border-slate-200 border-t-blue-600" />
                            Searching locations...
                          </div>
                        )}

                        {!suggestionsLoading &&
                          suggestions.length === 0 && (
                            <div className="px-4 py-4 text-sm text-slate-500">
                              No locations found.
                            </div>
                          )}

                        {!suggestionsLoading &&
                          suggestions.map((suggestion, index) => (
                            <button
                              key={`${suggestion.label}-${index}`}
                              type="button"
                              onMouseDown={(event) =>
                                event.preventDefault()
                              }
                              onClick={() =>
                                selectLocation(suggestion)
                              }
                              className="flex w-full items-center gap-3 border-b border-slate-100 px-4 py-3 text-left transition last:border-0 hover:bg-blue-50/70"
                            >
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
                                <svg
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="1.8"
                                  className="h-4 w-4"
                                >
                                  <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
                                  <circle cx="12" cy="10" r="2.5" />
                                </svg>
                              </div>

                              <div className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-semibold text-slate-800">
                                  {suggestion.label}
                                </span>

                                <span className="mt-0.5 block text-xs text-slate-400">
                                  {suggestion.lat.toFixed(4)}, {suggestion.lon.toFixed(4)}
                                </span>
                              </div>

                              <svg
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.8"
                                className="h-4 w-4 shrink-0 text-slate-300"
                              >
                                <path d="m9 18 6-6-6-6" />
                              </svg>
                            </button>
                          ))}
                      </div>
                    )}
                </div>
                )}
              </div>

              {/* FILTER STATUS */}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
                  {catalogueLoading ? (
                    <>
                      <span className="h-2 w-2 animate-pulse rounded-full bg-blue-500" />
                      Downloading complete catalogue...
                    </>
                  ) : catalogueError ? (
                    <>
                      <span className="h-2 w-2 rounded-full bg-amber-500" />
                      Complete catalogue download failed.
                    </>
                  ) : (
                    <>
                      <span className="h-2 w-2 rounded-full bg-emerald-500" />
                      Showing{" "}
                      <span className="font-semibold text-slate-800">
                        {filteredListings.length}
                      </span>
                      {" "}of {listings.length} properties
                    </>
                  )}
                </div>

                {isDistanceSort && (
                  <div className="inline-flex items-center gap-2 rounded-full bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700">
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      className="h-3.5 w-3.5"
                    >
                      <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
                      <circle cx="12" cy="10" r="2.5" />
                    </svg>
                    Distance from {selectedLocation.label}
                  </div>
                )}
              </div>

              {catalogueError && (
                <p className="mt-3 text-xs text-red-600">
                  Background download error: {catalogueError}
                </p>
              )}
            </section>

            {/* RESULTS HEADER */}
            {sortedListings.length > 0 && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold tracking-tight text-slate-900">
                    Properties
                  </h2>
                  <p className="mt-0.5 text-sm text-slate-500">
                    {sortedListings.length} matching properties
                  </p>
                </div>

                <div className="rounded-lg bg-white px-3 py-2 text-xs font-medium text-slate-500 shadow-sm ring-1 ring-slate-200">
                  Page {currentPage} of {totalPages}
                </div>
              </div>
            )}

            {/* TOP PAGINATION */}
            {sortedListings.length > 0 && (
              <div ref={paginationStartRef}>
                <Pagination
                  page={currentPage}
                  totalPages={totalPages}
                  onPrevious={goToPreviousPage}
                  onNext={goToNextPage}
                />
              </div>
            )}

            {/* DISTANCE GEOCODING PROGRESS */}
            {distanceGeocoding && (
              <div className="mb-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="mb-2 text-sm font-medium text-slate-600">
                  Preparing distance sorting: {distanceGeocodedCount}/{distanceGeocodingTotal} properties
                </p>

                <ProgressBar
                  current={distanceGeocodedCount}
                  total={distanceGeocodingTotal}
                />

                <p className="mt-2 text-xs text-slate-400">
                  Fetching coordinates for properties without cached locations.
                </p>
              </div>
            )}

            {/* EMPTY STATES */}
            {listings.length === 0 && (
              <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center shadow-sm">
                <p className="font-semibold text-slate-700">
                  No listings found
                </p>
                <p className="mt-1 text-sm text-slate-400">
                  There are currently no properties to display.
                </p>
              </div>
            )}

            {listings.length > 0 && sortedListings.length === 0 && (
              <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center shadow-sm">
                <p className="font-semibold text-slate-700">
                  No matching properties
                </p>
                <p className="mt-1 text-sm text-slate-400">
                  Try adjusting your price range or clearing your filters.
                </p>
              </div>
            )}

            {/* ================================================== */}
            {/* COMPACT PROPERTY CARDS */}
            {/* ================================================== */}

            {displayedListings.length > 0 && (
              <div className="grid gap-3">
                {displayedListings.map((item) => {
                  const hasMap =
                    item.lat != null &&
                    item.lon != null &&
                    (item.lat !== 0 || item.lon !== 0);

                  const itemDistance =
                    selectedLocation &&
                    item.lat != null &&
                    item.lon != null
                      ? distanceKm(
                          selectedLocation.lat,
                          selectedLocation.lon,
                          item.lat,
                          item.lon
                        )
                      : null;

                  return (
                    <article
                      key={item.id}
                      className="group grid grid-cols-[140px_minmax(0,1fr)] gap-3 rounded-xl border border-slate-200/80 bg-white p-3 shadow-sm transition duration-200 hover:border-slate-300 hover:shadow-md sm:gap-4 sm:p-4 lg:grid-cols-[140px_minmax(0,1fr)_300px]"
                    >
                      {/* IMAGE */}
                      {item.image ? (
                        <div className="col-start-1 row-start-1 h-24 overflow-hidden rounded-lg bg-slate-100 sm:h-28 lg:row-span-2 lg:h-32">
                          <img
                            src={item.image}
                            alt={item.title}
                            className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                          />
                        </div>
                      ) : (
                        <div className="col-start-1 row-start-1 flex h-24 items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-400 sm:h-28 lg:row-span-2 lg:h-32">
                          No image
                        </div>
                      )}

                      {/* PROPERTY INFORMATION */}
                      <div className="col-start-2 row-start-1 row-span-2 flex min-w-0 flex-col">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="line-clamp-2 text-sm font-semibold leading-snug text-slate-900 transition hover:text-blue-600 sm:text-base"
                        >
                          {item.title}
                        </a>

 

                        {/* BADGES */}
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {item.price != null && (
                            <span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">
                              {item.price.toLocaleString("sv-SE")} SEK
                            </span>
                          )}
                          {item.price != null && (
                            <span className="text-xs text-slate-400 self-center">
                              Estimated
                            </span>
                          )}
                        

                          {isDistanceSort && itemDistance != null && (
                            <span className="rounded-md bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700">
                              {itemDistance.toFixed(1)} km away
                            </span>
                          )}
                        </div>

                        {/* DATES */}
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                          {item.auction_date && (
                            <span>
                              {item.auction_date}
                            </span>
                          )}

                          {item.viewing_date && (
                            <span>
                              {item.viewing_date}
                            </span>
                          )}
                        </div>

                        {/* LINK */}
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-auto inline-flex items-center gap-1 pt-2 text-xs font-semibold text-blue-600 transition hover:text-blue-800"
                        >
                          View auction details

                          <svg
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            className="h-3.5 w-3.5"
                          >
                            <path d="M5 12h14M13 6l6 6-6 6" />
                          </svg>
                        </a>
                      </div>

                      {/* MAP */}
                      <div className="col-start-1 row-start-2 h-24 overflow-hidden rounded-lg bg-slate-100 sm:h-28 lg:col-start-3 lg:row-start-1 lg:row-span-2 lg:h-32">
                        {hasMap ? (
                          <MapView
                            lat={item.lat!}
                            lon={item.lon!}
                            title={item.title}
                          />
                        ) : item.geocode_address ? (
                          <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
                            <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
                            Loading...
                          </div>
                        ) : (
                          <div className="flex h-full items-center justify-center text-xs text-slate-400">
                            No address
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* BOTTOM PAGINATION */}
            {sortedListings.length > 0 && (
              <Pagination
                page={currentPage}
                totalPages={totalPages}
                onPrevious={goToPreviousPage}
                onNext={goToNextPage}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ============================================================
// MOBILE-FRIENDLY PRICE RANGE SLIDER
// ============================================================

type PriceRangeSliderProps = {
  min: number;
  max: number;
  rangeMax: number;
  minInputValue: string;
  maxInputValue: string;
  disabled: boolean;
  onMinInputChange: (value: string) => void;
  onMaxInputChange: (value: string) => void;
  onMinChange: (value: number) => void;
  onMaxChange: (value: number) => void;
};

function PriceRangeSlider({
  min,
  max,
  rangeMax,
  minInputValue,
  maxInputValue,
  disabled,
  onMinInputChange,
  onMaxInputChange,
  onMinChange,
  onMaxChange,
}: PriceRangeSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const activeThumb = useRef<"min" | "max" | null>(null);
  const [minInputFocused, setMinInputFocused] = useState(false);
  const [maxInputFocused, setMaxInputFocused] = useState(false);

  const formatInputPrice = (value: string) =>
    value === "" ? "" : Number(value).toLocaleString("sv-SE");

  const minPercent = (min / rangeMax) * 100;
  const maxPercent = (max / rangeMax) * 100;

  const formatPrice = (value: number) =>
    `${Math.round(value).toLocaleString("sv-SE")} SEK`;

  function valueFromPointer(clientX: number) {
    const track = trackRef.current;
    if (!track) return 0;

    const bounds = track.getBoundingClientRect();
    const position = Math.min(
      1,
      Math.max(0, (clientX - bounds.left) / Math.max(1, bounds.width))
    );

    return Math.round((position * rangeMax) / 10_000) * 10_000;
  }

  function updateActiveThumb(clientX: number) {
    const thumb = activeThumb.current;
    if (!thumb) return;

    const value = valueFromPointer(clientX);

    if (thumb === "min") {
      onMinChange(Math.min(value, Math.max(0, max - 10_000)));
    } else {
      onMaxChange(Math.max(value, Math.min(rangeMax, min + 10_000)));
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (disabled) return;

    const target = event.target as HTMLElement;
    const thumb = target.closest<HTMLElement>("[data-price-thumb]");
    const clickedThumb = thumb?.dataset.priceThumb as "min" | "max" | undefined;

    if (clickedThumb) {
      activeThumb.current = clickedThumb;
    } else {
      const value = valueFromPointer(event.clientX);
      const distanceToMin = Math.abs(value - min);
      const distanceToMax = Math.abs(value - max);

      // If the handles overlap or are equally close, choose by which side
      // of the range midpoint the user touched.
      activeThumb.current =
        distanceToMin === distanceToMax
          ? value <= (min + max) / 2 ? "min" : "max"
          : distanceToMin < distanceToMax ? "min" : "max";
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    updateActiveThumb(event.clientX);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (activeThumb.current) {
      updateActiveThumb(event.clientX);
    }
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    activeThumb.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    thumb: "min" | "max"
  ) {
    const current = thumb === "min" ? min : max;
    const lowerBound = thumb === "min" ? 0 : Math.min(rangeMax, min + 10_000);
    const upperBound = thumb === "min" ? Math.max(0, max - 10_000) : rangeMax;
    let next = current;

    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        next -= 10_000;
        break;
      case "ArrowRight":
      case "ArrowUp":
        next += 10_000;
        break;
      case "PageDown":
        next -= 100_000;
        break;
      case "PageUp":
        next += 100_000;
        break;
      case "Home":
        next = lowerBound;
        break;
      case "End":
        next = upperBound;
        break;
      default:
        return;
    }

    event.preventDefault();
    next = Math.min(upperBound, Math.max(lowerBound, next));

    if (thumb === "min") {
      onMinChange(next);
    } else {
      onMaxChange(next);
    }
  }

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span className={labelClass}>Price range</span>
        <span className="text-[11px] text-slate-400">SEK</span>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="minimum-price"
            className="mb-1 block text-xs font-medium text-slate-500"
          >
            Minimum price
          </label>
          <input
            id="minimum-price"
            type="text"
            inputMode="numeric"
            pattern="[0-9 ]*"
            placeholder="No minimum"
            value={
              minInputFocused
                ? minInputValue
                : formatInputPrice(minInputValue)
            }
            disabled={disabled}
            onFocus={() => setMinInputFocused(true)}
            onBlur={() => setMinInputFocused(false)}
            onChange={(event) => {
              const digits = event.target.value.replace(/\\D/g, "");

              if (digits === "") {
                onMinInputChange("");
                return;
              }

              const parsed = Number(digits);
              if (Number.isFinite(parsed)) {
                onMinInputChange(
                  String(Math.max(0, Math.min(parsed, max - 10_000)))
                );
              }
            }}
            className={inputClass}
          />
        </div>

        <div>
          <label
            htmlFor="maximum-price"
            className="mb-1 block text-xs font-medium text-slate-500"
          >
            Maximum price
          </label>
          <input
            id="maximum-price"
            type="text"
            inputMode="numeric"
            pattern="[0-9 ]*"
            placeholder="No maximum"
            value={
              maxInputFocused
                ? maxInputValue
                : formatInputPrice(maxInputValue)
            }
            disabled={disabled}
            onFocus={() => setMaxInputFocused(true)}
            onBlur={() => setMaxInputFocused(false)}
            onChange={(event) => {
              const digits = event.target.value.replace(/\\D/g, "");

              if (digits === "") {
                onMaxInputChange("");
                return;
              }

              const parsed = Number(digits);
              if (Number.isFinite(parsed)) {
                onMaxInputChange(
                  String(Math.max(min + 10_000, Math.min(parsed, rangeMax)))
                );
              }
            }}
            className={inputClass}
          />
        </div>
      </div>

      <div className="relative h-10">
        <div
          ref={trackRef}
          className={`absolute inset-x-3 inset-y-0 touch-none select-none ${disabled ? "opacity-50" : "cursor-pointer"}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-slate-200" />
          <div
            className="pointer-events-none absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-blue-600"
            style={{
              left: `${minPercent}%`,
              right: `${100 - maxPercent}%`,
            }}
          />

        <button
          type="button"
          role="slider"
          data-price-thumb="min"
          aria-label="Minimum price"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, max - 10_000)}
          aria-valuenow={min}
          aria-valuetext={min <= 0 ? "No minimum" : formatPrice(min)}
          disabled={disabled}
          onKeyDown={(event) => handleKeyDown(event, "min")}
          className="absolute top-1/2 z-10 h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-blue-600 shadow-md outline-none transition-shadow hover:shadow-lg focus-visible:ring-4 focus-visible:ring-blue-500/25 disabled:cursor-wait"
          style={{ left: `${minPercent}%` }}
        />

        <button
          type="button"
          role="slider"
          data-price-thumb="max"
          aria-label="Maximum price"
          aria-valuemin={Math.min(rangeMax, min + 10_000)}
          aria-valuemax={rangeMax}
          aria-valuenow={max}
          aria-valuetext={max >= rangeMax ? "No maximum" : formatPrice(max)}
          disabled={disabled}
          onKeyDown={(event) => handleKeyDown(event, "max")}
          className="absolute top-1/2 z-20 h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-blue-600 shadow-md outline-none transition-shadow hover:shadow-lg focus-visible:ring-4 focus-visible:ring-blue-500/25 disabled:cursor-wait"
          style={{ left: `${maxPercent}%` }}
        />
        </div>
      </div>

      <div className="mt-0.5 flex justify-between text-[10px] text-slate-400">
        <span>0 SEK</span>
        <span>{formatPrice(rangeMax)}</span>
      </div>
    </div>
  );
}

// ============================================================
// PROGRESS BAR
// ============================================================

type ProgressBarProps = {
  current: number;
  total: number;
};

function ProgressBar({
  current,
  total,
}: ProgressBarProps) {
  const percentage =
    total > 0 ? (current / total) * 100 : 0;

  return (
    <div className="h-2 w-full max-w-md overflow-hidden rounded-full bg-slate-100">
      <div
        className="h-full rounded-full bg-blue-600 transition-all duration-300"
        style={{
          width: `${percentage}%`,
        }}
      />
    </div>
  );
}

// ============================================================
// PAGINATION
// ============================================================

type PaginationProps = {
  page: number;
  totalPages: number;
  onPrevious: () => void;
  onNext: () => void;
};

function Pagination({
  page,
  totalPages,
  onPrevious,
  onNext,
}: PaginationProps) {
  return (
    <div className="my-6 flex items-center justify-center gap-3">
      <button
        onClick={onPrevious}
        disabled={page <= 1}
        className={buttonClass}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          className="mr-1.5 h-4 w-4"
        >
          <path d="m15 18-6-6 6-6" />
        </svg>
        Previous
      </button>

      <span className="rounded-xl bg-white px-4 py-2.5 text-sm font-medium text-slate-600 shadow-sm ring-1 ring-slate-200">
        <span className="text-slate-900">{page}</span>
        <span className="mx-1.5 text-slate-400">/</span>
        {totalPages}
      </span>

      <button
        onClick={onNext}
        disabled={page >= totalPages}
        className={buttonClass}
      >
        Next

        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          className="ml-1.5 h-4 w-4"
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
      </button>
    </div>
  );
}