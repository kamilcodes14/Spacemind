# Deterministic calculations in AI chat

For supported calculations, the chat model selects an operation and supplies
inputs; the backend validates them and computes the result with the shared
`supabase/functions/_shared/orbital-calculations.js` implementation. The
model-written numeric answer is ignored. The response includes the equation,
units, assumptions, and a structured record of inputs and outputs in the
research-tool citation. Calculation requests take priority over the paper-only
or forced-web setting; if the request cannot be routed to a supported
calculation, chat asks for supported inputs rather than falling through to an
LLM-generated numerical answer.

## Supported calculations

| Tool | Inputs and result | Model |
| --- | --- | --- |
| `orbital_period` | Central body and exactly one of circular-orbit altitude above the surface or radius from the centre (km); period in seconds, minutes, and hours | `T = 2π√(r³/μ)`, where `r = body radius + altitude` when altitude is supplied |
| `orbital_velocity` | Central body and exactly one of altitude above the surface or radius from the centre (km); circular speed in km/s and m/s | `v = √(μ/r)` |
| `escape_velocity` | Central body and exactly one of altitude above the surface (zero means surface) or radius from the centre (km); escape speed in km/s and m/s | `v_escape = √(2μ/r)` |
| `orbit` | Periapsis and apoapsis altitudes in km and inclination in degrees; semimajor axis, eccentricity, period, apsis speeds, and an approximate node rate | Kepler's third law, vis-viva, and first-order secular J2 |
| `hohmann` | Central body and initial/final circular-orbit altitudes in km; signed burns, total delta-v, and transfer time | Ideal coplanar Hohmann transfer |
| `unit_conversion` | A numeric value and exact source/target symbols of the same dimension | Direct scale-factor conversion |

Supported central bodies and fixed parameters are defined in the shared
calculation module: Earth (`μ = 398600.4418 km³/s²`, equatorial radius `6378.137 km`),
Moon (`4902.800066 km³/s²`, `1737.4 km`), Mars (`42828.375214 km³/s²`,
`3396.19 km`), and Sun (`132712440041.9394 km³/s²`, `695700 km`). These are
fixed model constants, not live ephemerides.

Unit conversion accepts only these exact, case-sensitive symbols:

- Length: `m`, `km`, `AU`, `R_Earth`, `R_Moon`, `R_Mars`, `R_Sun`
- Speed: `m/s`, `km/s`
- Time: `s`, `min`, `h`, `day`, `yr` (Julian year, 365.25 days)
- Angle: `rad`, `deg`
- Mass: `kg`, `g`, `t` (metric tonne)

Results are displayed to ten significant figures. The structured citation
retains the unrounded JavaScript numeric results for reproducibility.

## Assumptions and limitations

- Orbital calculations are Newtonian two-body models using spherical fixed
  radii and gravitational parameters. They do not model atmospheric drag,
  oblateness (except the explicitly approximate J2 node-rate output), other
  perturbations, relativity, or live ephemerides.
- `orbital_period` and `orbital_velocity` describe circular orbits. Use `orbit`
  for an ellipse; its apsis speeds use vis-viva.
- Escape speed is the ideal speed for reaching infinity with zero residual
  speed. It is not a launch delta-v budget and excludes rotation, atmosphere,
  steering, and propulsion losses.
- Hohmann transfers require circular coplanar endpoint orbits and instantaneous
  tangential burns. Interplanetary heliocentric results exclude planetary
  escape/capture, launch windows, and phase matching. Altitudes are measured
  above the named central body's fixed radius; for heliocentric examples use
  orbital radii minus the Sun radius as the supplied altitudes.
- Unsupported bodies, non-finite/out-of-range values, missing fields, and
  incompatible or unknown conversion units are rejected rather than estimated.
- Uploaded-dataset analysis, orbit decay, custom Python, and other tools that
  require user data or a numerical integration still run in Mission Lab after
  the user reviews and executes the Python recipe; chat does not claim those
  calculations have run.
