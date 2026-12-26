{{- define "agentroom.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "agentroom.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "agentroom.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* common labels; call with (dict "root" $ "component" "core") */}}
{{- define "agentroom.labels" -}}
helm.sh/chart: {{ include "agentroom.chart" .root }}
app.kubernetes.io/name: {{ include "agentroom.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/version: {{ .root.Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
app.kubernetes.io/part-of: agentroom
{{- with .component }}
app.kubernetes.io/component: {{ . }}
{{- end }}
{{- end -}}

{{- define "agentroom.selectorLabels" -}}
app.kubernetes.io/name: {{ include "agentroom.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{/* image ref; call with (dict "root" $ "image" .Values.core.image) */}}
{{- define "agentroom.image" -}}
{{- $tag := .image.tag | default .root.Values.imageTag | default .root.Chart.AppVersion -}}
{{- printf "%s:%s" .image.repository $tag -}}
{{- end -}}

{{- define "agentroom.secretName" -}}
{{- if .Values.secrets.existingSecret -}}
{{- .Values.secrets.existingSecret -}}
{{- else -}}
{{- printf "%s-secrets" (include "agentroom.fullname" .) -}}
{{- end -}}
{{- end -}}

{{- define "agentroom.svc" -}}
{{- printf "%s-%s" (include "agentroom.fullname" .root) .component -}}
{{- end -}}

{{- define "agentroom.podSecurityContext" -}}
{{- toYaml .Values.podSecurityContext }}
{{- end -}}

{{- define "agentroom.containerSecurityContext" -}}
{{- toYaml .Values.containerSecurityContext }}
{{- end -}}

{{/* env shared by core and its init-db initContainer */}}
{{- define "agentroom.core.env" -}}
{{- $secret := include "agentroom.secretName" . -}}
{{- if and (not .Values.postgres.enabled) (not .Values.postgres.external.enabled) -}}
{{- fail "set postgres.enabled=true or postgres.external.enabled=true" -}}
{{- end -}}
- name: PORT
  value: {{ .Values.core.port | quote }}
{{- if .Values.postgres.external.enabled }}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef: {name: {{ $secret }}, key: database-url}
{{- else }}
- name: POSTGRES_PASSWORD
  valueFrom:
    secretKeyRef: {name: {{ $secret }}, key: postgres-password}
# $(POSTGRES_PASSWORD) is expanded by the kubelet, so the password stays in the Secret.
# Use a URL-safe password (letters, digits, - _ .) or postgres.external with a full URL.
- name: DATABASE_URL
  value: {{ printf "postgresql+psycopg://%s:$(POSTGRES_PASSWORD)@%s:5432/%s" .Values.postgres.user (include "agentroom.svc" (dict "root" . "component" "postgres")) .Values.postgres.database | quote }}
{{- end }}
- name: AGENTROOM_SECRET_KEY
  valueFrom:
    secretKeyRef: {name: {{ $secret }}, key: secret-key}
- name: GATEWAY_SECRET
  valueFrom:
    secretKeyRef: {name: {{ $secret }}, key: gateway-secret}
- name: RELAY_PUBLISH_SECRET
  valueFrom:
    secretKeyRef: {name: {{ $secret }}, key: relay-publish-secret}
- name: RELAY_JWT_SECRET
  valueFrom:
    secretKeyRef: {name: {{ $secret }}, key: relay-jwt-secret}
{{- with .Values.core.extraEnv }}
{{ toYaml . }}
{{- end }}
{{- end -}}
