# Makefile for GNOME Generative Noise Extension
#
# Usage:
#   make -f tools/Makefile          # Builds the zip package (default)
#   make -f tools/Makefile install  # Builds and installs the extension
#
# Note: This Makefile expects to be run from the project root directory.

SHELL := /bin/bash
.ONESHELL:
.DELETE_ON_ERROR:
MAKEFLAGS += --warn-undefined-variables
MAKEFLAGS += --no-builtin-rules

# ---------------------------
# Configuration
# ---------------------------

# Commands
NPM := npm
JQ := jq
GLIB_COMPILE_SCHEMAS := glib-compile-schemas
GNOME_EXTENSIONS := gnome-extensions
GJS := gjs

# Files and Directories
METADATA := metadata.json
DIST_DIR := ./dist
SCHEMAS_DIR := schemas
SCHEMA_XML := $(SCHEMAS_DIR)/org.gnome.shell.extensions.com.github.kyleabaker.gnome-generative-noise.gschema.xml

# Colors for logging
BLUE := \033[1;34m
YELLOW := \033[1;33m
RED := \033[1;31m
NC := \033[0m

# Helper functions
define log_info
    echo -e '$(BLUE)[INFO]$(NC) $1'
endef

define log_warn
    echo -e '$(YELLOW)[WARN]$(NC) $1'
endef

define log_error
    echo -e '$(RED)[ERROR]$(NC) $1'
endef

# Read UUID from metadata.json (evaluated lazily)
UUID = $(shell $(JQ) -r .uuid $(METADATA))
ZIPNAME = $(UUID).shell-extension.zip
ZIP_PATH = $(DIST_DIR)/$(ZIPNAME)

# ---------------------------
# Targets
# ---------------------------

.PHONY: all check format format-check lint test schemas clean build zip install

all: zip

# Check required commands
check:
	@for cmd in $(NPM) $(JQ) $(GLIB_COMPILE_SCHEMAS) $(GNOME_EXTENSIONS) $(GJS); do \
		command -v $$cmd >/dev/null 2>&1 || { $(call log_error, "$$cmd is required but not installed."); exit 1; }; \
	done

# Format code in-place (explicit developer target; not invoked by lint/build)
format: check
	@$(call log_info, "Formatting code...")
	$(NPM) run format

# Verify code formatting without modifying files
format-check: check
	@$(call log_info, "Checking code formatting...")
	$(NPM) run format:check

# Lint code without rewriting source files
lint: check
	@$(call log_info, "Running lint...")
	$(NPM) run lint

# Run standalone GJS defensive property and fuzz tests
test: check
	@$(call log_info, "Running GJS property and fuzz tests...")
	$(NPM) test

# Compile schemas
schemas: check
	@if [ -d "$(SCHEMAS_DIR)" ]; then \
		$(call log_info, "Compiling schemas..."); \
		$(GLIB_COMPILE_SCHEMAS) "$(SCHEMAS_DIR)/"; \
	fi

# Clean dist folder
clean:
	@$(call log_info, "Clearing dist folder...")
	rm -rf "$(DIST_DIR)"

# Create zip package via gnome-extensions pack
zip: lint test schemas clean
	@$(call log_info, "Creating extension bundle via gnome-extensions pack...")
	mkdir -p "$(DIST_DIR)"
	$(GNOME_EXTENSIONS) pack . \
		--force \
		--extra-source=core \
		--extra-source=src \
		--extra-source=icons \
		--extra-source=LICENSE \
		--schema="$(SCHEMA_XML)" \
		--out-dir="$(DIST_DIR)"
	@$(call log_info, "Packaged as: $(ZIP_PATH)")

# Backwards-compatible alias for packaging
build: zip

# Install and enable extension
install: zip
	@$(call log_info, "Installing GNOME extension...")
	$(GNOME_EXTENSIONS) install "$(ZIP_PATH)" --force
	@$(call log_info, "Enabling GNOME extension...")
	$(GNOME_EXTENSIONS) enable "$(UUID)"
	@$(call log_info, "Build and install complete. Please restart GNOME Shell (Alt+F2, r) or log out/in.")
