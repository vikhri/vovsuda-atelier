<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Заявка с формы ателье. Заказ из неё создаёт администратор.
        Schema::create('order_requests', function (Blueprint $table) {
            $table->id();
            $table->uuid('uuid')->unique(); // Ключ формы: повтор той же отправки не создаёт вторую заявку.
            $table->string('customer');
            $table->string('phone');
            $table->string('email')->nullable();
            $table->string('service');
            $table->string('garment');
            $table->date('desired_date')->nullable();
            $table->text('wishes')->nullable();
            $table->string('reference_url', 500)->nullable();
            $table->string('heard_from')->nullable();
            foreach (['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as $utm) {
                $table->string($utm, 150)->nullable();
            }
            $table->timestamp('consent_pd_at');
            $table->string('consent_pd_version');
            $table->timestamp('consent_marketing_at')->nullable();
            $table->string('status')->default('new')->index();
            $table->foreignId('order_id')->nullable()->unique()->constrained('orders');
            $table->foreignId('handled_by')->nullable()->constrained('employees');
            $table->timestamp('handled_at')->nullable();
            $table->timestamp('created_at');
        });

        Schema::create('order_request_files', function (Blueprint $table) {
            $table->id();
            $table->foreignId('request_id')->constrained('order_requests');
            $table->string('path'); // Внутри закрытого диска local, вне веб-корня.
            $table->string('name');
            $table->string('mime');
            $table->unsignedInteger('size');
            $table->timestamp('created_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('order_request_files');
        Schema::dropIfExists('order_requests');
    }
};
