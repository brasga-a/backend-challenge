#!/usr/bin/env bash
# Cria as filas SQS FIFO (design/02). Roda em /etc/localstack/init/ready.d.
# Idempotente: create-queue com os mesmos atributos devolve a fila existente.
set -euo pipefail

REGION="${AWS_DEFAULT_REGION:-us-east-1}"

dlq_url=$(awslocal sqs create-queue \
  --region "$REGION" \
  --queue-name wager-transactions-dlq.fifo \
  --attributes FifoQueue=true \
  --query QueueUrl --output text)

dlq_arn=$(awslocal sqs get-queue-attributes \
  --region "$REGION" \
  --queue-url "$dlq_url" \
  --attribute-names QueueArn \
  --query Attributes.QueueArn --output text)

awslocal sqs create-queue \
  --region "$REGION" \
  --queue-name wager-transactions.fifo \
  --attributes "{\"FifoQueue\":\"true\",\"RedrivePolicy\":\"{\\\"deadLetterTargetArn\\\":\\\"${dlq_arn}\\\",\\\"maxReceiveCount\\\":\\\"5\\\"}\"}" \
  > /dev/null

awslocal sqs create-queue \
  --region "$REGION" \
  --queue-name wagering-events.fifo \
  --attributes FifoQueue=true \
  > /dev/null

echo "init-sqs: filas prontas"
