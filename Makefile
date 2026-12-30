NODE := mise exec node --

.PHONY: renovate
renovate:
	mise trust --yes
	$(NODE) node scripts/renovate.ts

.PHONY: bundles
bundles:
	mise trust --yes
	$(NODE) npm ci --ignore-scripts
	$(NODE) npm run build
