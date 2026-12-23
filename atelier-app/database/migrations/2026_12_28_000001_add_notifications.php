<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Клиентка отметила, что Telegram у неё нет или получать там сообщения неудобно.
        foreach (['order_requests', 'orders'] as $name) {
            Schema::table($name, function (Blueprint $table) {
                $table->boolean('no_telegram')->default(false);
            });
        }

        // Очередь и журнал уведомлений, см. App\Notices. О прошлых событиях письма не отправляются.
        Schema::create('notices', function (Blueprint $table) {
            $table->id();
            $table->string('key')->index(); // О чём: status:<заказ>, meeting:<встреча>, request:<заявка>…
            $table->foreignId('order_id')->nullable()->constrained();
            $table->foreignId('request_id')->nullable()->constrained('order_requests');
            $table->string('state')->default('pending');
            $table->string('value')->nullable(); // Что было на момент отправки: публичный статус или время встречи.
            $table->string('text')->nullable(); // Какой текст выбран, ключ App\Notices::TITLES.
            $table->string('recipient')->nullable();
            $table->unsignedInteger('attempts')->default(0);
            $table->timestamp('next_at')->nullable();
            $table->string('error', 500)->nullable();
            $table->timestamp('created_at');
            $table->timestamp('done_at')->nullable();
            $table->index(['state', 'next_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('notices');
        foreach (['orders', 'order_requests'] as $name) {
            Schema::table($name, function (Blueprint $table) {
                $table->dropColumn('no_telegram');
            });
        }
    }
};
