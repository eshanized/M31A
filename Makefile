# Makefile for m31a

.PHONY: help install build build-sandbox build-all build-binary package-arch install-arch test lint format preflight clean start debug release run-npx create-alias install-local uninstall-local

SKIP_INSTALL ?= true

# `sudo make install-arch` runs every recipe as root, which breaks Arch
# packaging (makepkg refuses root) and leaves root-owned build artifacts that
# later non-root builds cannot overwrite. Run build steps as the user who
# invoked sudo; only the pacman install step needs root.
ifeq ($(shell id -u),0)
ifneq ($(strip $(SUDO_USER)),)
RUN_AS_USER := runuser -u $(SUDO_USER) -- env HOME=$(shell getent passwd $(SUDO_USER) | cut -d: -f6)
else
RUN_AS_USER :=
endif
SUDO :=
else
RUN_AS_USER :=
SUDO ?= sudo
endif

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
	$(RUN_AS_USER) npm install

# build_binary.js skips its own clean/install when SKIP_INSTALL=true, so make
# sure dependencies exist first (and are owned by the invoking user).
node_modules:
	$(RUN_AS_USER) npm install

build:
	$(RUN_AS_USER) npm run build


build-all:
	$(RUN_AS_USER) npm run build:all

test:
	$(RUN_AS_USER) npm run test

lint:
	$(RUN_AS_USER) npm run lint

format:
	$(RUN_AS_USER) npm run format

preflight:
	$(RUN_AS_USER) npm run preflight

clean:
	$(RUN_AS_USER) npm run clean

start:
	$(RUN_AS_USER) npm run start

debug:
	$(RUN_AS_USER) npm run debug


run-npx:
	$(RUN_AS_USER) npx https://github.com/eshanized/M31A

create-alias:
	$(RUN_AS_USER) scripts/create_alias.sh

install-local:
	$(RUN_AS_USER) npm run build && npm config set prefix ~/.npm-global && export PATH=~/.npm-global/bin:$$PATH && npm link

uninstall-local:
	$(RUN_AS_USER) npm config set prefix ~/.npm-global && export PATH=~/.npm-global/bin:$$PATH && npm unlink m31a

build-binary: node_modules
	$(RUN_AS_USER) env SKIP_INSTALL=$(SKIP_INSTALL) npm run build:binary

package-arch: build-binary
	$(RUN_AS_USER) node scripts/packaging/build-linux-packages.mjs --formats arch

install-arch: package-arch
	@pkg=$$(node -e "import { readFileSync } from 'node:fs'; import { resolveArtifactPaths } from './scripts/packaging/metadata.mjs'; const v = JSON.parse(readFileSync('package.json', 'utf8')).version; console.log(resolveArtifactPaths({ rawVersion: v, target: 'linux-x64', outDir: 'dist/installers/linux-x64' }).arch);"); \
	echo "Installing $$pkg..."; \
	$(SUDO) pacman -U --noconfirm "$$pkg"
