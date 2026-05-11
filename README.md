# 📦 FreteZap

Assistente de frete inteligente via WhatsApp com integração Melhor Envio + SuperFrete.

## Arquivos do projeto

```
fretezap/
├── server.js       ← Backend principal (Node.js)
├── index.html      ← Interface web do chat
├── package.json    ← Dependências do projeto
├── .env.example    ← Copie para .env e preencha
└── README.md
```

## Instalação rápida

### 1. Instalar dependências
```
npm install
```

### 2. Configurar variáveis
```
Copie o arquivo .env.example e renomeie para .env
Preencha com suas chaves de API
```

### 3. Rodar o servidor
```
node server.js
```

### 4. Testar
Acesse: http://localhost:3000/health

## Variáveis de ambiente (.env)

| Variável | Onde pegar |
|----------|-----------|
| ANTHROPIC_API_KEY | console.anthropic.com → API Keys |
| MELHOR_ENVIO_TOKEN | melhorenvio.com.br/painel/gerenciar/tokens |
| SUPERFRETE_TOKEN | app.superfrete.com/configuracoes/integracoes |
| EVOLUTION_API_KEY | Definido por você ao instalar a Evolution API |

## Rotas

- POST /chat → Chat via interface web
- POST /webhook → Recebe mensagens do WhatsApp
- GET /health → Status das APIs
- GET /qrcode → QR Code para conectar WhatsApp

## WhatsApp (Evolution API)

```bash
# Instalar via Docker
docker run -d --name evolution-api -p 8080:8080 -e AUTHENTICATION_API_KEY=fretezap123 atendai/evolution-api:latest

# Criar instância
curl -X POST http://localhost:8080/instance/create -H "apikey: fretezap123" -H "Content-Type: application/json" -d "{\"instanceName\":\"fretezap\",\"qrcode\":true}"

# Ver QR Code
http://localhost:3000/qrcode
```

## Ir para produção

1. Suba o backend no Render.com (gratuito)
2. Instale a Evolution API em um servidor VPS
3. Configure o webhook com a URL pública
4. Mude MELHOR_ENVIO_ENV e SUPERFRETE_ENV para "production"
