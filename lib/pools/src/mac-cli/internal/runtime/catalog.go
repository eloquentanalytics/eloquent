package runtime

// CatalogEntry mirrors the JSON manifest the pool publishes at
// pools.eloquentanalytics.com/api/desktop/catalog. v0 of the CLI
// vendors a small built-in catalog (see DefaultCatalog) so we can
// run before the pool service ships; production will fetch and cache.
type CatalogEntry struct {
	ID              string             `json:"id"`
	DisplayName     string             `json:"displayName"`
	Parameters      int64              `json:"parameters"`
	Quantization    string             `json:"quantization"`
	WeightsBytes    int64              `json:"weightsBytes"`
	RAMRequirement  int                `json:"ramRequirementGB"`
	Competences     []string           `json:"competences"`
	Runtimes        []RuntimeVariant   `json:"runtimes"`
	MinimumChip     string             `json:"minimumChip"`
	TokensPerSec    map[string]float64 `json:"tokensPerSec,omitempty"`
}

// RuntimeVariant lets one model id be served via multiple paths
// (Ollama / MLX) with their own hashes and ids.
type RuntimeVariant struct {
	Kind          string `json:"kind"` // "ollama" or "mlx"
	ModelID       string `json:"modelId,omitempty"`
	Repo          string `json:"repo,omitempty"`
	WeightsSHA256 string `json:"weightsSHA256"`
	WeightsURL    string `json:"weightsURL,omitempty"`
}

// DefaultCatalog is a small vendored catalog for local development
// only. The pool's real catalog endpoint replaces this in production
// (and its responses are signed; v0 of the CLI does not yet verify
// the signature — TODO).
func DefaultCatalog() []CatalogEntry {
	return []CatalogEntry{
		{
			ID:           "llama3.3-70b-instruct-q4",
			DisplayName:  "Llama 3.3 70B Instruct (Q4)",
			Parameters:   70_000_000_000,
			Quantization: "Q4_K_M",
			WeightsBytes: 42_000_000_000,
			RAMRequirement: 48,
			Competences:    []string{"chat", "summarization", "code-light"},
			Runtimes: []RuntimeVariant{
				{
					Kind:    "ollama",
					ModelID: "llama3.3:70b-instruct-q4_K_M",
					// Placeholder hash — DO NOT use in production.
					WeightsSHA256: "0000000000000000000000000000000000000000000000000000000000000000",
				},
			},
			MinimumChip:  "M2",
			TokensPerSec: map[string]float64{"M3": 12, "M4": 18},
		},
		{
			ID:           "qwen2.5-14b-instruct",
			DisplayName:  "Qwen 2.5 14B Instruct",
			Parameters:   14_000_000_000,
			Quantization: "Q4_K_M",
			WeightsBytes: 9_200_000_000,
			RAMRequirement: 16,
			Competences:    []string{"chat", "code", "summarization"},
			Runtimes: []RuntimeVariant{
				{
					Kind:    "ollama",
					ModelID: "qwen2.5:14b-instruct-q4_K_M",
					WeightsSHA256: "0000000000000000000000000000000000000000000000000000000000000000",
				},
			},
			MinimumChip:  "M1",
			TokensPerSec: map[string]float64{"M2": 28, "M3": 40, "M4": 55},
		},
	}
}

// FindEntry returns the entry with the given id, or nil.
func FindEntry(catalog []CatalogEntry, id string) *CatalogEntry {
	for i := range catalog {
		if catalog[i].ID == id {
			return &catalog[i]
		}
	}
	return nil
}

// OllamaVariant returns the Ollama-shaped runtime variant for an
// entry, or nil if none.
func (e *CatalogEntry) OllamaVariant() *RuntimeVariant {
	for i := range e.Runtimes {
		if e.Runtimes[i].Kind == "ollama" {
			return &e.Runtimes[i]
		}
	}
	return nil
}
