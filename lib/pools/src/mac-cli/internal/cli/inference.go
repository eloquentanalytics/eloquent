package cli

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"time"

	"github.com/eloquentanalytics/eloquent-pool/internal/runtime"
	"github.com/spf13/cobra"
)

func newInferenceCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "inference",
		Short: "Probe and smoke-test the local Ollama instance",
	}
	cmd.AddCommand(
		newInferenceHealthCmd(),
		newInferenceListCmd(),
		newInferenceTestCmd(),
	)
	return cmd
}

func newInferenceHealthCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "health",
		Short: "Hit /api/version on the local Ollama",
		RunE: func(cmd *cobra.Command, args []string) error {
			client := runtime.NewOllamaClient(ollamaEndpoint())
			ctx, cancel := context.WithTimeout(cmd.Context(), 5*time.Second)
			defer cancel()
			version, err := client.Health(ctx)
			if err != nil {
				return printableErr(err)
			}
			fmt.Printf("endpoint:     %s\n", client.SocketPath)
			fmt.Printf("ollama:       %s\n", version)
			return nil
		},
	}
}

func newInferenceListCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List models loaded in the local Ollama",
		RunE: func(cmd *cobra.Command, args []string) error {
			client := runtime.NewOllamaClient(ollamaEndpoint())
			ctx, cancel := context.WithTimeout(cmd.Context(), 5*time.Second)
			defer cancel()
			models, err := client.ListModels(ctx)
			if err != nil {
				return printableErr(err)
			}
			if len(models) == 0 {
				fmt.Println("(no models pulled yet; try `ollama pull qwen2.5:0.5b`)")
				return nil
			}
			for _, m := range models {
				fmt.Println(m)
			}
			return nil
		},
	}
}

func newInferenceTestCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "test <model>",
		Short: "Send a single completion to the local Ollama as a smoke test",
		Long: `Builds an OpenAI-shaped chat completion request and posts it to
the local Ollama. The response body is printed to stdout — the
same body the polling daemon would forward to the pool's complete
service. Use this to verify Ollama + model + transport before
turning on the full daemon.`,
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			model := args[0]
			prompt, _ := cmd.Flags().GetString("prompt")
			if prompt == "" {
				prompt = "Say hello in one short sentence."
			}

			client := runtime.NewOllamaClient(ollamaEndpoint())

			// Sanity-check that Ollama is reachable before we send a
			// request that could block for minutes on cold load.
			probeCtx, probeCancel := context.WithTimeout(cmd.Context(), 5*time.Second)
			if _, err := client.Health(probeCtx); err != nil {
				probeCancel()
				return printableErr(fmt.Errorf("ollama unreachable at %s: %w", client.SocketPath, err))
			}
			probeCancel()

			reqBody := map[string]any{
				"model": model,
				"messages": []map[string]string{
					{"role": "user", "content": prompt},
				},
				"stream": false,
			}
			raw, _ := json.Marshal(reqBody)

			fmt.Fprintf(os.Stderr, "→ POST %s /v1/chat/completions (model=%s)\n", client.SocketPath, model)
			start := time.Now()

			ctx, cancel := context.WithTimeout(cmd.Context(), 5*time.Minute)
			defer cancel()
			respBody, err := client.ChatCompletion(ctx, raw)
			if err != nil {
				return printableErr(err)
			}
			elapsed := time.Since(start)

			fmt.Fprintf(os.Stderr, "← %d bytes in %s\n\n", len(respBody), elapsed.Round(time.Millisecond))
			// Pretty-print if it's valid JSON.
			var pretty any
			if err := json.Unmarshal(respBody, &pretty); err == nil {
				if formatted, err := json.MarshalIndent(pretty, "", "  "); err == nil {
					fmt.Println(string(formatted))
					return nil
				}
			}
			fmt.Println(string(respBody))
			return nil
		},
	}
	cmd.Flags().String("prompt", "", "override the default prompt")
	return cmd
}
