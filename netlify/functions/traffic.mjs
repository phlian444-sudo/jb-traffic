
export default async (request) => {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) {
    return Response.json({ error: "Missing GOOGLE_MAPS_API_KEY" }, { status: 503 });
  }

  const url = new URL(request.url);
  const origin = (url.searchParams.get("origin") || "").trim();

  if (!origin || origin.length > 250) {
    return Response.json({ error: "Invalid origin" }, { status: 400 });
  }

  const destinations = [
    ["市中心 / 南边", "City Square, Johor Bahru, Malaysia"],
    ["市中心 / 南边", "Plaza Pelangi, Johor Bahru, Malaysia"],
    ["市中心 / 南边", "Hospital Sultanah Aminah, Johor Bahru, Malaysia"],
    ["市中心 / 南边", "KSL City Mall, Johor Bahru, Malaysia"],
    ["市中心 / 南边", "Larkin Sentral, Johor Bahru, Malaysia"],
    ["市中心 / 南边", "Mid Valley Southkey, Johor Bahru, Malaysia"],
    ["市中心 / 南边", "Danga Bay, Johor Bahru, Malaysia"],
    ["市中心 / 南边", "Komtar JBCC, Johor Bahru, Malaysia"],
    ["东边", "Permas Jaya, Johor Bahru, Malaysia"],
    ["东边", "Masai, Johor, Malaysia"],
    ["东边", "Mount Austin, Johor Bahru, Malaysia"],
    ["东边", "AEON Mall Tebrau City, Johor Bahru, Malaysia"],
    ["东边", "Taman Molek, Johor Bahru, Malaysia"],
    ["东边", "Johor Jaya, Johor Bahru, Malaysia"],
    ["东边", "Setia Indah, Johor Bahru, Malaysia"],
    ["东北边", "Ulu Tiram, Johor, Malaysia"],
    ["东北边", "Kota Tinggi, Johor, Malaysia"],
    ["西边", "AEON Mall Bukit Indah, Johor Bahru, Malaysia"],
    ["西边", "Puteri Harbour, Iskandar Puteri, Malaysia"],
    ["西边", "Paradigm Mall Johor Bahru, Malaysia"],
    ["西边", "LEGOLAND Malaysia, Iskandar Puteri, Malaysia"],
    ["西边", "Sutera Mall, Johor Bahru, Malaysia"],
    ["西边", "Skudai, Johor Bahru, Malaysia"],
    ["西边", "Pulai, Johor Bahru, Malaysia"],
    ["西边", "Gelang Patah, Johor, Malaysia"],
    ["西边", "Pontian, Johor, Malaysia"],
    ["北边", "Setia Tropika, Johor Bahru, Malaysia"],
    ["北边", "Johor Premium Outlets, Kulai, Johor, Malaysia"],
    ["北边", "Senai International Airport, Johor, Malaysia"],
    ["北边", "AEON Mall Kulai, Johor, Malaysia"]
  ];

  const body = {
    origins: [{ waypoint: { address: origin } }],
    destinations: destinations.map(([, address]) => ({
      waypoint: { address }
    })),
    travelMode: "DRIVE",
    routingPreference: "TRAFFIC_AWARE_OPTIMAL",
    departureTime: new Date().toISOString()
  };

  try {
    const response = await fetch(
      "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask":
            "originIndex,destinationIndex,duration,staticDuration,distanceMeters,status,condition"
        },
        body: JSON.stringify(body)
      }
    );

    const raw = await response.text();

    if (!response.ok) {
      let detail = raw;
      try {
        detail = JSON.parse(raw).error?.message || raw;
      } catch {}
      return Response.json(
        { error: `Google Routes API error: ${detail}` },
        { status: response.status }
      );
    }

    let elements;
    try {
      const parsed = JSON.parse(raw);
      elements = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      elements = raw.trim().split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line));
    }

    const routes = destinations.map(([group, address], index) => {
      const item = elements.find(
        x => x.destinationIndex === index && x.originIndex === 0
      );

      const ok = item &&
        (!item.status || item.status.code === 0) &&
        item.condition !== "ROUTE_NOT_FOUND";

      return {
        group,
        name: address.split(",")[0],
        duration: ok && item.duration
          ? Number.parseFloat(item.duration)
          : null,
        staticDuration: ok && item.staticDuration
          ? Number.parseFloat(item.staticDuration)
          : null,
        distance: ok ? item.distanceMeters ?? null : null
      };
    });

    const successCount = routes.filter(
      route => route.duration !== null
    ).length;

    return Response.json({
      provider: "Google Routes API",
      origin,
      total: destinations.length,
      successCount,
      routes,
      fetchedAt: new Date().toISOString()
    }, {
      headers: { "Cache-Control": "no-store" }
    });

  } catch (error) {
    return Response.json({
      error: `Server error: ${error.message}`
    }, { status: 500 });
  }
};
