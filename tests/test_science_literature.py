import json
import unittest
from unittest.mock import patch

from src.science.literature import (
    LiteratureSearchError, deduplicate_papers, search_arxiv, search_literature,
    search_nasa_ads, search_nasa_ntrs, search_semantic_scholar,
)


class LiteratureTests(unittest.TestCase):
    def test_deduplicate_by_doi_and_merge_provider_sources(self):
        rows = [
            {"provider": "arxiv", "title": "A Study", "doi": "10.1/ABC", "abstract": ""},
            {"provider": "semantic_scholar", "title": "Different title", "doi": "https://doi.org/10.1/abc", "abstract": "summary"},
        ]
        result = deduplicate_papers(rows)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["abstract"], "summary")
        self.assertEqual(set(result[0]["provider_sources"]), {"arxiv", "semantic_scholar"})

    def test_query_and_limit_validation(self):
        with self.assertRaises(LiteratureSearchError):
            search_literature(" ")
        with self.assertRaises(LiteratureSearchError):
            search_literature("stars", limit=100)

    @patch("src.science.literature._request")
    def test_arxiv_atom_normalization(self, request):
        request.return_value = b"""<?xml version='1.0'?><feed xmlns='http://www.w3.org/2005/Atom'><entry><id>https://arxiv.org/abs/1234.5678</id><title> Test paper </title><summary>Abstract here</summary><published>2025-01-01T00:00:00Z</published><author><name>A. Author</name></author></entry></feed>"""
        result = search_arxiv("exoplanet")
        self.assertEqual(result[0]["provider"], "arxiv")
        self.assertEqual(result[0]["year"], 2025)
        self.assertEqual(result[0]["authors"], ["A. Author"])

    @patch("src.science.literature._request")
    def test_semantic_scholar_normalization(self, request):
        request.return_value = json.dumps({"data":[{"paperId":"p1","title":"Paper","year":2024,"authors":[{"name":"A"}],"externalIds":{"DOI":"10.1/x"},"openAccessPdf":{"url":"https://example.org/p.pdf"}}]}).encode()
        self.assertEqual(search_semantic_scholar("topic")[0]["doi"], "10.1/x")

    @patch("src.science.literature._request")
    def test_ads_requires_token_and_normalizes(self, request):
        with self.assertRaises(LiteratureSearchError):
            search_nasa_ads("topic")
        request.return_value = json.dumps({"response":{"docs":[{"bibcode":"2024ApJ...","title":["Paper"],"author":["A"],"year":"2024","doi":["10.1/a"]}]}}).encode()
        self.assertEqual(search_nasa_ads("topic", api_token="secret")[0]["year"], 2024)

    @patch("urllib.request.urlopen")
    def test_ntrs_post_adapter(self, urlopen):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): return None
            def read(self, size): return json.dumps({"results":[{"id":"123","title":"NASA Paper","publicationDate":"2023-02-01","authors":["A"]}]}).encode()
        urlopen.return_value = Response()
        self.assertEqual(search_nasa_ntrs("propulsion")[0]["provider"], "nasa_ntrs")


if __name__ == "__main__":
    unittest.main()
