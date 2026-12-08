# Makefile for m31a

.PHONY: help install build build-sandbox build-all build-binary package-arch install-arch test lint format preflight clean start debug release run-npx create-alias install-local uninstall-local

SKIP_INSTALL ?= true

help:
	@echo "Makefile for m31a"
	@echo ""
	@echo "Usage:"
	@echo "  make install          - Install npm dependencies"
	@echo "  make build            - Build the main project"
	@echo "  make build-all        - Build the main project and sandbox"
	@echo "  make build-binary     - Build the standalone SEA binary (SKIP_INSTALL=$(SKIP_INSTALL))"
	@echo "  make package-arch     - Build the SEA binary and Arch Linux package"
	@echo "  make install-arch     - Build and install the Arch Linux package via pacman"
	@echo "  make test             - Run the test suite"
	@echo "  make lint             - Lint the code"
	@echo "  make format           - Format the code"
	@echo "  make preflight        - Run formatting, linting, and tests"
	@echo "  make clean            - Remove generated files"
	@echo "  make start            - Start the M31A"
	@echo "  make debug            - Start the M31A in debug mode"
	@echo ""
	@echo "  make run-npx          - Run the CLI using npx (for testing the published package)"
	@echo "  make create-alias     - Create an 'm31a' alias for your shell"
	@echo "  make install-local    - Build and install the CLI globally via npm link"
	@echo "  make uninstall-local  - Remove the locally installed CLI"

install:
	npm install

build:
	npm run build


build-all:
	npm run build:all

test:
	npm run test

lint:
	npm run lint

format:
	npm run format

preflight:
	npm run preflight

clean:
	npm run clean

start:
	npm run start

debug:
	npm run debug


run-npx:
	npx https://github.com/eshanized/M31A

create-alias:
	scripts/create_alias.sh

install-local:
	npm run build && npm config set prefix ~/.npm-global && export PATH=~/.npm-global/bin:$$PATH && npm link

uninstall-local:
	npm config set prefix ~/.npm-global && export PATH=~/.npm-global/bin:$$PATH && npm unlink m31a

build-binary:
	SKIP_INSTALL=$(SKIP_INSTALL) npm run build:binary

package-arch: build-binary
	node scripts/packaging/build-linux-packages.mjs --formats arch

install-arch: package-arch
	@pkg=$$(node -e "import { readFileSync } from 'node:fs'; import { resolveArtifactPaths } from './scripts/packaging/metadata.mjs'; const v = JSON.parse(readFileSync('package.json', 'utf8')).version; console.log(resolveArtifactPaths({ rawVersion: v, target: 'linux-x64', outDir: 'dist/installers/linux-x64' }).arch);"); \
	echo "Installing $$pkg..."; \
	sudo pacman -U --noconfirm "$$pkg"
