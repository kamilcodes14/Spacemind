import pytest

from src.science.astronomy import (
    AstronomyValidationError,
    analyze_light_curve,
    analyze_spectrum,
)


def test_light_curve_median_normalization_and_phase():
    result = analyze_light_curve(
        [0, 1, 2, 3, 4],
        [10, 10, 8, 10, 10],
        [0.1, 0.1, 0.2, 0.1, 0.1],
        period=2,
        epoch=0,
    )
    assert result["baseline_flux_median"] == 10
    assert result["normalized_flux"] == [1, 1, 0.8, 1, 1]
    assert result["normalized_uncertainty"][2] == pytest.approx(0.02)
    assert result["phase"] == [0, -0.5, 0, -0.5, 0]
    assert "no detrending, transit fitting" in result["warnings"][0]


@pytest.mark.parametrize(
    "time,flux",
    [
        ([0, 1, 1], [1, 2, 3]),
        ([0, 1, 2], [1, float("nan"), 3]),
        ([0, 1], [1, 2]),
        ([0, 1, 2], [0, 0, 0]),
    ],
)
def test_light_curve_rejects_invalid_series(time, flux):
    with pytest.raises(AstronomyValidationError):
        analyze_light_curve(time, flux)


def test_spectrum_integral_and_feature_candidates():
    result = analyze_spectrum(
        [400, 401, 402, 403, 404, 405, 406],
        [1, 1, 1, 8, 1, 1, 1],
    )
    assert result["integrated_flux_trapezoid"] == pytest.approx(13)
    assert result["feature_candidates"] == [
        {"index": 3, "wavelength": 403.0, "kind": "emission_candidate", "residual": 7.0}
    ]
    assert "not confirmed spectral lines" in result["warnings"][1]


def test_spectrum_rejects_non_monotonic_wavelength():
    with pytest.raises(AstronomyValidationError, match="strictly increasing"):
        analyze_spectrum([1, 3, 2], [1, 2, 1])
