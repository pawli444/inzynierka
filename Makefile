.DEFAULT_GOAL := help
.PHONY: help up down reset logs seed frontend test bench load zap wait

help: ## Show available commands
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z_-]+:.*## / {printf "%-10s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

up: ## Build and start the development stack
	docker compose up --build -d --wait postgres redis mailhog adminer
	node --import tsx scripts/dev-database.ts migrate
	docker compose up --build -d --wait

down: ## Stop the development stack
	docker compose down

reset: ## Remove development volumes and recreate the stack
	docker compose down -v
	$(MAKE) up

logs: ## Follow the last 100 lines from all containers
	docker compose logs -f --tail=100

seed: ## Seed menu and private development demo accounts
	node --import tsx scripts/dev-database.ts seed

frontend: ## Run the React development server in the foreground
	npm run dev:frontend

test: ## Run isolated offline backend tests, frontend tests and frontend build
	npm test
	npm run test:frontend
	npm run build:frontend

bench: ## Show benchmark options (runs require explicit parameters)
	npm run benchmark -- --help

load: ## Run the isolated k6 smoke (build current application images)
	npm run test:load -- --scenario smoke --build

zap: ## Run a local passive ZAP baseline (start the local API first)
	npm run security:zap

wait: ## Wait for the local gateway health endpoint
	./scripts/wait-for-healthy.sh http://localhost:$${GATEWAY_PORT:-8080}/health
