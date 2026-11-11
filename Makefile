.DEFAULT_GOAL := help
.PHONY: help up down reset logs seed test bench load zap wait

help: ## Show available commands
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z_-]+:.*## / {printf "%-10s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

up: ## Build and start the development stack
	docker compose up --build -d --wait

down: ## Stop the development stack
	docker compose down

reset: ## Remove development volumes and recreate the stack
	docker compose down -v
	docker compose up --build -d

logs: ## Follow the last 100 lines from all containers
	docker compose logs -f --tail=100

seed: ## Import the idempotent menu dataset
	npm run db:generate --workspace=@nutriplan/menu-service
	npm run db:migrate:menu
	npm run seed:menu
	npm run validate:menu

test: ## Start isolated dependencies and run unit and integration tests
	docker compose -f docker-compose.test.yml up -d --wait
	trap 'docker compose -f docker-compose.test.yml down' EXIT; npm run db:generate --workspace=@nutriplan/users-service && npm run db:generate --workspace=@nutriplan/menu-service && npm run db:generate --workspace=@nutriplan/recommendations-service && npm run db:generate --workspace=@nutriplan/orders-service && npm run db:generate --workspace=@nutriplan/payments-service && npm run db:migrate:users:test && npm run db:migrate:menu:test && npm run db:migrate:orders:test && npm run db:migrate:payments:test && npm test && npm run test:frontend && npm run build:frontend && npm run test:integration

bench: ## Run optimizer benchmarks (implemented with EPIC-04)
	@echo "Optimizer benchmarks are added in EPIC-04."

load: ## Run k6 load scenarios (implemented with EPIC-12)
	@echo "Load scenarios are added in EPIC-12."

zap: ## Run the security scan (implemented with EPIC-11)
	@echo "The ZAP runner is added in EPIC-11."

wait: ## Wait for the local gateway health endpoint
	./scripts/wait-for-healthy.sh http://localhost:$${GATEWAY_PORT:-8080}/health
