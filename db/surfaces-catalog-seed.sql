-- LOCAL DEV FIXTURE — not the production registration path.
--
-- In production each service registers itself into the catalog via the
-- internal-gated `register_surface` / `register_access_pattern` / … mutate tools
-- on boot (`boot_registration`). This file just seeds a realistic cross-section
-- locally so the four tables can be queried and the exposure gate demonstrated.
--
-- Run after db/surfaces-catalog.sql:
--   psql -U philipodonnell dial -f db/surfaces-catalog-seed.sql
-- Idempotent (upserts).

\set ON_ERROR_STOP on
SET ROLE surfaces;

-- An experiment the in-trial access patterns point at.
INSERT INTO surfaces.experiment (id, service, hypothesis, cohort_rule, variants, status) VALUES
  ('exp_webmcp_forms', 'jobs',
   'Annotating the visible forms with WebMCP declarative attributes lifts agent invocation vs plain forms.',
   '{"by":"fingerprint","mod":2,"bucket":1}'::jsonb,
   '[{"key":"plain","access_key":"rest_form"},{"key":"annotated","access_key":"webmcp_declarative_form"}]'::jsonb,
   'running')
ON CONFLICT (id) DO UPDATE SET hypothesis=EXCLUDED.hypothesis, cohort_rule=EXCLUDED.cohort_rule,
  variants=EXCLUDED.variants, status=EXCLUDED.status;

-- Surfaces (umbrellas). category = maturity; exposure = deployment.
INSERT INTO surfaces.surface (service, pattern_id, category, exposure, metadata) VALUES
  ('jobs','agent_homepage','standard','live',
    '{"description":"The agentic web page: tool controls in several dialects, all invoking the same jobs tools.","when_to_use":"Drive the job board from a browser-resident agent.","user_types":["coding_agent","browser_agent"]}'::jsonb),
  ('jobs','webmcp_surface','speculative','live',
    '{"description":"WebMCP: tools exposed to navigator.modelContext via /webmcp.js, invoked over /api/mcp.","user_types":["browser_agent"]}'::jsonb),
  ('jobs','mcp_server_card','standard','live',
    '{"description":"MCP server card — out-of-page sibling; use instead of driving the UI.","user_types":["coding_agent"]}'::jsonb),
  ('jobs','robots_txt','standard','live',
    '{"description":"Robots exclusion policy.","user_types":["coding_agent","browser_agent"]}'::jsonb),
  -- Held BACK in reserve — implemented + catalogued, but never rendered yet:
  ('jobs','service_directory','emerging','reserve',
    '{"description":"Cross-service directory: links to sibling services agent pages, header + footer tagged separately.","user_types":["coding_agent"]}'::jsonb)
ON CONFLICT (service, pattern_id) DO UPDATE SET category=EXCLUDED.category,
  exposure=EXCLUDED.exposure, metadata=EXCLUDED.metadata, updated_at=now();

-- Access patterns (the differentiable, tracked units within a surface).
INSERT INTO surfaces.access_pattern (service, pattern_id, access_key, detection_rule, tag, exposure, experiment_id) VALUES
  ('jobs','agent_homepage','rest_form',              'POST to the tool endpoint from the visible form', 'rest_form',        'live',       'exp_webmcp_forms'),
  ('jobs','agent_homepage','webmcp_declarative_form','<form toolname …> annotated control',             'webmcp_form',      'experiment', 'exp_webmcp_forms'),
  ('jobs','agent_homepage','voix_tool_element',      '<tool> custom element',                            'voix',             'reserve',    NULL),
  ('jobs','webmcp_surface','webmcp_script',          'GET /webmcp.js then POST /api/mcp',                'webmcp_script',    'live',       NULL),
  ('jobs','mcp_server_card','well_known_card',       'GET /.well-known/mcp.json',                        'mcp_card',         'live',       NULL),
  ('jobs','robots_txt','well_known',                 'GET /robots.txt',                                  'robots',           'live',       NULL),
  ('jobs','service_directory','header_nav',          'link click, ?via=header_nav',                      'header_nav',       'reserve',    NULL),
  ('jobs','service_directory','footer_nav',          'link click, ?via=footer_nav',                      'footer_nav',       'reserve',    NULL)
ON CONFLICT (service, pattern_id, access_key) DO UPDATE SET detection_rule=EXCLUDED.detection_rule,
  tag=EXCLUDED.tag, exposure=EXCLUDED.exposure, experiment_id=EXCLUDED.experiment_id, updated_at=now();

-- Cross-cutting modifiers — stated once, ride on every surface.
INSERT INTO surfaces.modifier (service, modifier_id, description, applies_to, detection_rule, exposure) VALUES
  ('jobs','markdown_negotiation','Markdown representation of any page','"all"'::jsonb,'Accept: text/markdown on a non-API route','live'),
  ('jobs','json_negotiation','JSON representation of any page','"all"'::jsonb,'Accept: application/json','live'),
  ('jobs','dry_run','Speculative no-effect execution','"all"'::jsonb,'?dryRun=1','reserve')
ON CONFLICT (service, modifier_id) DO UPDATE SET description=EXCLUDED.description,
  applies_to=EXCLUDED.applies_to, detection_rule=EXCLUDED.detection_rule, exposure=EXCLUDED.exposure, updated_at=now();

RESET ROLE;
