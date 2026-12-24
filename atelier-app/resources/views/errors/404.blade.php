@extends('service')
@section('code', 'Ошибка 404')
@section('title', 'Страница не найдена')
@section('text', request()->is('atelier/kabinet*') ? 'Возможно, ссылка устарела или заказ оформлен на другую почту.' : 'Проверьте адрес. Возможно, ссылка устарела.')
