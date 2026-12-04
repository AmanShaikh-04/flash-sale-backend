resource "random_password" "wr_secret" {
  length  = 32
  special = false
}

resource "aws_secretsmanager_secret" "wr_secret" {
  name                    = "${var.name}/wr-secret"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "wr_secret" {
  secret_id     = aws_secretsmanager_secret.wr_secret.id
  secret_string = random_password.wr_secret.result
}