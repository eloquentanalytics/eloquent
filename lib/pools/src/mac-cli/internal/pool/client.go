// Package pool is the HTTP client for the pool service
// (pools.eloquentanalytics.com). All identity/enrollment/earnings/
// cashout reads and writes go through this client.
package pool

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

type Client struct {
	BaseURL string
	HTTP    *http.Client
}

func New(baseURL string) *Client {
	return &Client{
		BaseURL: baseURL,
		HTTP: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

// Identity is the pool's view of a user identity. Mirrors the JSON
// shape declared in SPEC.md §6.2.
type Identity struct {
	ID                 string `json:"id"`
	Email              string `json:"email"`
	LegalName          string `json:"legalName,omitempty"`
	Country            string `json:"country,omitempty"`
	KYCStatus          string `json:"kycStatus"`
	KYCCompletedAt     string `json:"kycCompletedAt,omitempty"`
	TaxFormKind        string `json:"taxFormKind,omitempty"`
	TaxFormSubmittedAt string `json:"taxFormSubmittedAt,omitempty"`
	PaymentsStatus     string `json:"paymentsStatus"`
}

// Balance is the pool's reply to GET /api/identities/:id/balance.
type Balance struct {
	AvailableMills      int64  `json:"available_mills"`
	AvailableDisplay    string `json:"available_display"`
	InFlightMills       int64  `json:"in_flight_mills"`
	PaidToDateMills     int64  `json:"paid_to_date_mills"`
	EarningsToDateMills int64  `json:"earnings_to_date_mills"`
	MinCashoutMills     int64  `json:"min_cashout_mills"`
}

// GetIdentity fetches the identity record for the signed-in user.
func (c *Client) GetIdentity(ctx context.Context, sessionToken, identityID string) (*Identity, error) {
	url := c.BaseURL + "/api/identities/" + identityID
	var ident struct {
		Identity Identity `json:"identity"`
	}
	if err := c.get(ctx, sessionToken, url, &ident); err != nil {
		return nil, err
	}
	return &ident.Identity, nil
}

// GetBalance fetches the identity's available cash-out balance.
func (c *Client) GetBalance(ctx context.Context, sessionToken, identityID string) (*Balance, error) {
	url := c.BaseURL + "/api/identities/" + identityID + "/balance"
	var b Balance
	if err := c.get(ctx, sessionToken, url, &b); err != nil {
		return nil, err
	}
	return &b, nil
}

func (c *Client) get(ctx context.Context, sessionToken, url string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	if sessionToken != "" {
		req.Header.Set("Authorization", "Bearer "+sessionToken)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("pool: %s %s -> HTTP %d: %s",
			req.Method, url, resp.StatusCode, string(body))
	}
	return json.Unmarshal(body, out)
}

func (c *Client) postJSON(ctx context.Context, sessionToken, url string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, body)
	if err != nil {
		return err
	}
	if sessionToken != "" {
		req.Header.Set("Authorization", "Bearer "+sessionToken)
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(resp.Body)
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("pool: POST %s -> HTTP %d: %s", url, resp.StatusCode, string(respBody))
	}
	if out != nil {
		return json.Unmarshal(respBody, out)
	}
	return nil
}

